# @ifc-lite/ids

## 5.2.0

### Minor Changes

- [#16213](https://github.com/LTplus-AG/ifc-lite/pull/16213) [`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160) Thanks [@louistrue](https://github.com/louistrue)! - Report unreadable IDS inputs and unverifiable bounds as not-evaluated instead of silently passing prohibiting rules:
  
  - `@ifc-lite/ids`: fail closed on unverifiable numeric or unparseable restriction bounds before applying `prohibited` inversion, preserve source STEP reference and unit-context evidence through applicability and requirement evaluation (including nested complex members and type-inherited sets), and expose optional `SpecificationResult.notEvaluated` and `IDSValidationSummary.notEvaluatedSpecifications` while keeping fail-closed `status: 'fail'` compatibility and definite-failure precedence.
  - `@ifc-lite/cli`: exit with code `2` from `ids` when no specification genuinely failed and at least one could not be evaluated, surface unreadable-input details, and report unknown IFC entity or standard property warnings.
  - `@ifc-lite/mcp`: include `notEvaluatedSpecifications` and IDS structure warnings in `ids_validate` results, and honor cancellation signals during validation.
  - `@ifc-lite/bcf`: emit dedicated "could not be checked" topics for incomplete IDS specifications while emitting failure topics only for proven violations when both occur.

### Patch Changes

- Updated dependencies [[`341dfa0`](https://github.com/LTplus-AG/ifc-lite/commit/341dfa06774d8146c836c8f6e5467cf4d5f4c52f), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8), [`b042ee7`](https://github.com/LTplus-AG/ifc-lite/commit/b042ee7da034374f677c896a5034a99fc1a442bb), [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb), [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6), [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2), [`6fa9bc4`](https://github.com/LTplus-AG/ifc-lite/commit/6fa9bc4fad2718014ccec25a6fa171c7ed0af4e9), [`fb2ec73`](https://github.com/LTplus-AG/ifc-lite/commit/fb2ec736371ba368f05678897d53ae5308f03d99)]:
  - @ifc-lite/parser@11.10.1

## 5.1.4

### Patch Changes

- [#16066](https://github.com/LTplus-AG/ifc-lite/pull/16066) [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09) Thanks [@louistrue](https://github.com/louistrue)! - Temperatures in degrees Celsius are now compared in kelvin with their zero point. 20 °C and 293.15 K count as the same temperature in the model comparison of the viewer, the CLI and the MCP server, and 20 °C no longer counts as 20 K. The same holds for rules that compare in SI, for rules that compare two temperatures, and for a temperature limit written to IDS, also in degrees Fahrenheit. Degrees Celsius with an SI prefix get their zero point too, also in IDS checks, in the IFC5 export and in the display units of the viewer. Values per degree, such as a thermal transmittance, are unchanged.
- Updated dependencies [[`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09), [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5), [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`82846b8`](https://github.com/LTplus-AG/ifc-lite/commit/82846b80a24a5cfb0a22c89440635627ebecc538), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`3f310c6`](https://github.com/LTplus-AG/ifc-lite/commit/3f310c69ac7d00b31ef5343ee2732c79f4009323), [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/parser@11.10.0
  - @ifc-lite/data@7.6.1
  - @ifc-lite/encoding@2.7.0

## 5.1.3

### Patch Changes

- Updated dependencies [[`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f)]:
  - @ifc-lite/parser@11.9.1

## 5.1.2

### Patch Changes

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve leading zeros when matching classification codes and system names against IDS simple values and enumerations. A code of `03` no longer satisfies a requirement for `3`.

- [#15872](https://github.com/LTplus-AG/ifc-lite/pull/15872) [`af03f23`](https://github.com/LTplus-AG/ifc-lite/commit/af03f239adcbb28ca86c7f7ad0122a0e76297b24) Thanks [@louistrue](https://github.com/louistrue)! - Speed up IDS validation of numeric-looking product codes by using the property value index when all stored values compare as text.

- [#15686](https://github.com/LTplus-AG/ifc-lite/pull/15686) [`659f88e`](https://github.com/LTplus-AG/ifc-lite/commit/659f88edf4078a1004b96ba9b87a070efb24c5bd) Thanks [@louistrue](https://github.com/louistrue)! - Fail closed on `xs:integer` (and derived integer base) restriction bounds and length/digit counts outside the JavaScript safe integer range across XML parsing, validation, diagnostics, auditing, and XML serialization instead of silently rounding them. Evaluate `xs:length`, `xs:minLength`, and `xs:maxLength` using Unicode code points rather than UTF-16 code units in both matching and mismatch diagnostics.

- [#15826](https://github.com/LTplus-AG/ifc-lite/pull/15826) [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce) Thanks [@louistrue](https://github.com/louistrue)! - When a STEP file repeats an express ID, the last record wins. Columnar parsing reports discarded records through `onDiagnostic` and `console.warn`. IDS applicability checks, SDK queries and relationship lookups, and MCP GlobalId lookups now use only the surviving records.
  
  STEP export skips raw source passthrough for repeated IDs, writes each ID once and warns about dropped records. EXPRESS validation checks the last record and still reports `duplicate-id`.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - The new piece of a split element carries the current name, including one changed in the session, and now also the description, object type and tag (the long name for a space). Previously it got the name from the file and none of the others.
  
  Newly created walls, slabs, beams, columns, members, plates, roofs, doors, windows, openings and spaces, split pieces included, now keep a name, description, object type, tag or long name that looks like a STEP reference (number sign and 12), an enumeration (`.A.`), a derived marker (`*`), or null (`$`), including in export warnings and tabular/IFCX exports. Previously such a text was saved as a reference, an enumeration, a derived value or nothing.
  
  `@ifc-lite/parser` now exports `SKIP_DISPLAY_ATTRS` so overlay attribute synthesis omits the same non-display slots as loaded entities.
- Updated dependencies [[`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`1d882f6`](https://github.com/LTplus-AG/ifc-lite/commit/1d882f6332b1539f134c067e1bfd57ecde013ab1), [`3222c2a`](https://github.com/LTplus-AG/ifc-lite/commit/3222c2a076db2041915779b52419671b237cef69), [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`cefcef7`](https://github.com/LTplus-AG/ifc-lite/commit/cefcef7a9abc53562170a967fce9d1296cbc9d9b), [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255), [`b34fbe0`](https://github.com/LTplus-AG/ifc-lite/commit/b34fbe0adc63f52ebe09208a06101334ad4af1f3), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f8a1fbc`](https://github.com/LTplus-AG/ifc-lite/commit/f8a1fbcb3aa450120a0fa41e223953378e52301c), [`661aa79`](https://github.com/LTplus-AG/ifc-lite/commit/661aa7923e3dee5bdf05a97f0d4fa90586a1c5b9), [`c3c5a3d`](https://github.com/LTplus-AG/ifc-lite/commit/c3c5a3d4b0e4a47d9a42b31ddd3895cc458264e1), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`394e82e`](https://github.com/LTplus-AG/ifc-lite/commit/394e82e93dfbd7f851adf6cffc993754a5034b28), [`f536402`](https://github.com/LTplus-AG/ifc-lite/commit/f5364020035d89d9ea068fb479110ec631aafb4f), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/parser@11.9.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/codegen@1.21.7
  - @ifc-lite/encoding@2.6.1

## 5.1.1

### Patch Changes

- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94)]:
  - @ifc-lite/data@7.5.1
  - @ifc-lite/parser@11.8.1

## 5.1.0

### Minor Changes

- [#15276](https://github.com/LTplus-AG/ifc-lite/pull/15276) [`7c36e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7c36e6b62b8364b529535c97a406f7e4b176a5fb) Thanks [@louistrue](https://github.com/louistrue)! - Speed up IDS validation when a specification selects elements only by partOf, classification, material, or property without an entity type. Previously, validation scanned every entity in the model for each such specification; it now narrows candidates from the model's existing relationship and property indexes while preserving identical results and report order. `IFCDataAccessor` has four new optional methods for this: `getEntitiesWithProperties`, `getEntitiesWithClassifications`, `getEntitiesWithMaterials` and `getEntitiesWithPartOf`.

### Patch Changes

- [#15326](https://github.com/LTplus-AG/ifc-lite/pull/15326) [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2) Thanks [@louistrue](https://github.com/louistrue)! - - `@ifc-lite/parser`: add optional `lengthUnitUnknown?: true` on `IfcDataStore` so sourceless tabular stores can explicitly mark an unknown, refused, absent (including older servers omitting `length_unit_scale`), or multi-project length unit without conflating it with an absent scale on synthetic stores.
  - `@ifc-lite/export`: leave out file quantities with `reason: 'unknown-unit'` in IFC5 export when `lengthUnitUnknown` is set, when a sourceless tabular store has more than one `IfcProject`, or when a sourceless tabular store has `lengthUnitScale !== 1` and a file area/volume quantity has no explicit unit; emit `stats.serverLengthUnitNote` once per IFC5 export when lengths are converted with a non-1 project scale on a sourceless tabular store.
  - `@ifc-lite/ids`: keep area and volume values unconverted (`1`) for sourceless tabular stores instead of squaring/cubing `lengthUnitScale`, and ignore `lengthUnitScale` when `lengthUnitUnknown` is set or a sourceless tabular store has more than one `IfcProject`.
  
  **Breaking for `@ifc-lite/export`:** `StepExporter`, `exportToStep` and `MergedExporter` now throw for a model without STEP records (`sourceKind: 'tabular'`), for example one opened from an IFCX file or through the server. Before, they wrote an IFC file without the content of that model, and gave no warning.
  
  - A merge that includes such a model now stops as a whole. Before, the file held the other models and left this one out without a warning. Remove such models from the list before you merge.
  - Elements created in the session on top of such a model can no longer be written to STEP. Before, the file held only those elements.
  
  To export such a model with its content, use `Ifc5Exporter`, which writes IFCX.

- [#15293](https://github.com/LTplus-AG/ifc-lite/pull/15293) [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5) Thanks [@louistrue](https://github.com/louistrue)! - A value in an SI unit with a prefix or a name IFC does not define, such as `.BANANA.`, is no longer labelled or converted as if the prefix were missing or the unit not declared. The property and quantity cards show the number from the file without a unit. The totals of a selection leave such a quantity out and report how many elements are affected. The same holds for a derived unit or a conversion factor built on such a unit. A readable unit for the same measure, and a unit without a prefix, work as before. Quantities in any other unit that cannot be read lose the wrong `m`, `m²` or `m³` label too. A map unit whose conversion factor is stated in such a unit no longer counts as resolved. The MCP tools `geometry_volume` and `geometry_area` return `unit: null` then.
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`0318b68`](https://github.com/LTplus-AG/ifc-lite/commit/0318b6889a6d77555740d700b190fbc1e90de893), [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`144e3da`](https://github.com/LTplus-AG/ifc-lite/commit/144e3da5b2460bc0389113fe80050fffa05c7ff6), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`e6e00be`](https://github.com/LTplus-AG/ifc-lite/commit/e6e00be9da52d6fd46c55114201a595b0bba5b31), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f), [`52e9bef`](https://github.com/LTplus-AG/ifc-lite/commit/52e9bef0909b3aa1a58ec54d41a8fc4e71408a69), [`529aa81`](https://github.com/LTplus-AG/ifc-lite/commit/529aa814367332bf3c1479892e5bbdd18dee6e32), [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`21734a9`](https://github.com/LTplus-AG/ifc-lite/commit/21734a9a2ddfebc429b4b45b344bb4f5ff4d01c3), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`a7290bc`](https://github.com/LTplus-AG/ifc-lite/commit/a7290bc1fab0e7edcecb4cbc0ff512eac3edb60e), [`868eeb7`](https://github.com/LTplus-AG/ifc-lite/commit/868eeb731cfd602c4ed3b50d3247f1836397f302), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`8db63ef`](https://github.com/LTplus-AG/ifc-lite/commit/8db63ef05c3411d1828d6cade51b25302d836ba1), [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0
  - @ifc-lite/parser@11.8.0
  - @ifc-lite/codegen@1.21.6

## 5.0.3

### Patch Changes

- Updated dependencies [[`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`9d42934`](https://github.com/LTplus-AG/ifc-lite/commit/9d42934790783609e063fc4eb2f67469bcf31950)]:
  - @ifc-lite/data@7.4.2
  - @ifc-lite/parser@11.7.0

## 5.0.2

### Patch Changes

- Updated dependencies [[`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`ae6e19c`](https://github.com/LTplus-AG/ifc-lite/commit/ae6e19cb7bd16f81c5106d9b8acf4048db360529), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4), [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820), [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631)]:
  - @ifc-lite/data@7.4.1
  - @ifc-lite/parser@11.6.0
  - @ifc-lite/encoding@2.6.0

## 5.0.1

### Patch Changes

- Updated dependencies [[`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`40fe077`](https://github.com/LTplus-AG/ifc-lite/commit/40fe077b958239d4119ec42db3749da0cc8ec467), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`64dde22`](https://github.com/LTplus-AG/ifc-lite/commit/64dde22e39b72c737a7d20242e3c8e1ab2cb77c8), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`1dbc12f`](https://github.com/LTplus-AG/ifc-lite/commit/1dbc12fa70d2533aed33e58d8691b8145e5c1238), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`a4e2a63`](https://github.com/LTplus-AG/ifc-lite/commit/a4e2a63887e7bb2e41d3a5b5439f291dd2120d9e), [`14bebcb`](https://github.com/LTplus-AG/ifc-lite/commit/14bebcbd7d010a206b3ceb89b645db2e1b29fc78), [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82)]:
  - @ifc-lite/parser@11.5.2
  - @ifc-lite/data@7.4.0

## 5.0.0

### Major Changes

- [#13990](https://github.com/LTplus-AG/ifc-lite/pull/13990) [`2b83102`](https://github.com/LTplus-AG/ifc-lite/commit/2b83102f4c0e3f4b962526581d5b7c33b083c8ff) Thanks [@louistrue](https://github.com/louistrue)! - Breaking: align IDS audit code prefixes (`E_*` / `W_*` / `I_*`) with `IDSAuditIssue.severity` and split property-set applicability from missing properties ([#13919](https://github.com/LTplus-AG/ifc-lite/issues/13919)).
  
  Callers dispatching on `IDSAuditIssue.code` should update the six remapped findings:
  
  - `W_IFC_DATATYPE_MISMATCH` → `E_IFC_DATATYPE_MISMATCH` (`error`: declared `@dataType` disagrees with the standard property type; `W_IFC_DATATYPE_MISMATCH` remains in `IDSAuditCode` as a deprecated alias for type compatibility, but is no longer emitted).
  - `E_IFC_PROP_NOT_IN_PSET` (at `*.propertySet`) → `E_IFC_PSET_NOT_APPLICABLE` (`error`: standard property set does not apply to the target entity). Missing properties in a standard property set (at `*.baseName`) continue to emit `E_IFC_PROP_NOT_IN_PSET`.
  - `E_XSD_REQUIRED_ATTR` (at `info.title`, `warning`) → `W_XSD_MISSING_TITLE`.
  - `E_XSD_STRUCTURE` (at `*.requirements`, `warning`) → `W_XSD_NO_REQUIREMENTS`.
  - `E_RESTRICTION_EMPTY` (blank entry in `xs:enumeration`, `warning`) → `W_RESTRICTION_EMPTY_ENTRY`.
  - `E_RESTRICTION_RANGE` (`xs:length` combined with `xs:minLength`/`xs:maxLength`, `warning`) → `W_RESTRICTION_LENGTH_CONFLICT`.
  
  Every `IDSAuditCode` member now documents its severity alongside the type definition.

### Minor Changes

- [#13982](https://github.com/LTplus-AG/ifc-lite/pull/13982) [`f5a8117`](https://github.com/LTplus-AG/ifc-lite/commit/f5a8117160f591ac054bbfb74fd0ef85a31b92bc) Thanks [@louistrue](https://github.com/louistrue)! - Localise IDS document audit messages via `IDSAuditOptions.translator` and `IDSAuditOptions.locale` (`en`, `de`, `fr`, `it`, `ru`). Every `IDSAuditIssue` now carries a stable `detail.key` (`IDSAuditMessageKey`) along with every interpolated parameter in `detail`, and the built-in locale catalogues include the `audit` message table so callers can localise audit findings through the same translation service used for IDS validation.

### Patch Changes

- Updated dependencies [[`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1), [`59b92d3`](https://github.com/LTplus-AG/ifc-lite/commit/59b92d3e9870a5889f7e6454e3c9c9d986b720f7)]:
  - @ifc-lite/data@7.3.1
  - @ifc-lite/codegen@1.21.5

## 4.1.1

### Patch Changes

- [#13733](https://github.com/LTplus-AG/ifc-lite/pull/13733) [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.
- Updated dependencies [[`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641), [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`9909b64`](https://github.com/LTplus-AG/ifc-lite/commit/9909b64a78ce9b71c4f3299271644f170ad527b1), [`8c2f4c0`](https://github.com/LTplus-AG/ifc-lite/commit/8c2f4c046f38de478e5c902d2f0e2189e4767e40)]:
  - @ifc-lite/parser@11.5.1
  - @ifc-lite/data@7.3.0
  - @ifc-lite/codegen@1.21.4

## 4.1.0

### Minor Changes

- [#13369](https://github.com/LTplus-AG/ifc-lite/pull/13369) [`98356b4`](https://github.com/LTplus-AG/ifc-lite/commit/98356b4e96b1dd8158b4113955a09dab1fc49613) Thanks [@louistrue](https://github.com/louistrue)! - IDS Studio opens IDS-Light files (`.yaml`, `.yml`, `.json`) as a new document, listing what the import changed or left out as notes; when the clipboard is unavailable or refused, Copy notes saves them as a text file. `importIdsLight` does the same in code. Each imported specification records its source file in the sidecar's provenance, so an `.idsz` bundle keeps it; new sidecar ops `meta.provenance.add` and `meta.provenance.remove` write it and undo exactly. A partOf facet can now name no relation (any relation counts), and the Studio relation picker offers it. An import over 1 MB, 2,000 facets or 20,000 values is refused, and so is IDS-Light whose aliases expand past 50,000 rules, facets and values; a requirement the IDS audit refuses for its cardinality is left out with a note, an allowed value its XSD base does not hold (`0000-01-01` under `xs:date`) is dropped with a note, a requirement whose datatype was written is left out with a note when none of its values fit, and a prohibited one or a boolean attribute when any does not; otherwise values that miss a type guessed from the name are dropped and the check kept. A specification whose applicability value cannot be written, or with no requirement left, is left out. The gate checks date, dateTime and time literals on the calendar. An IDS date must now be a real day; its year may be signed or longer than four digits (`-0001`, `10000`) but not zero (`2025-02-31` and `0000-01-01` are refused, as libxml2 refuses them), and such a year orders correctly against a date bound (past eight digits, dates in the same or adjacent years order by date and time, and years further apart by year). `writeIdsXml` refuses a lone surrogate, which has no UTF-8 form. `@ifc-lite/ids` exports `isValidXsdDateTimeLiteral`, `isValidLexicalForXsType`, `auditRequirementCardinality` and `notXmlChar`. An imported literal under a typed base is written trimmed, and checked as the IDS audit checks it (a bare `INF` is dropped, and the gate now refuses it under xs:double too).

- [#13544](https://github.com/LTplus-AG/ifc-lite/pull/13544) [`3ddc22d`](https://github.com/LTplus-AG/ifc-lite/commit/3ddc22dddbe4b91d64ff2e57ca8b0d41d8d20c3b) Thanks [@louistrue](https://github.com/louistrue)! - IDS Studio opens requirement sheets (`.xlsx` first worksheet, `.csv`) as a new document. `importSheet` reads columns by their headers, finds the header row below a title or legend, and infers each requirement's value from its rows; what it could not read is listed as notes. A sheet follows the IDS-Light import rules: a requirement the IDS audit refuses (an optional property with no data type) is left out with a note, a prohibited property gets no data type, a requirement is left out when dropping its value would change what it asks (a prohibited one, or a value its written data type rejects), a cell XML cannot carry is refused with its row and column, and a file over 1 MB is refused before it is read. Values are read under their data type's XSD base, as the IDS audit reads them, and written with that base (`1` to `5` under `Integer` is an xs:integer range; `1.5` under it, or `0000-01-01` under `IfcDate`, leaves the requirement out). A data type cell that names no IFC type (`xs:string`, `m²`) is ignored with a note. Prohibited rows of a requirement stay apart from its allowed rows, so a prohibited value is never merged into an allowed list; required and optional rows merge as required, with a note; a blank cardinality takes the one another row of the requirement states. A classification needs a system, a URI must parse, and a sheet or file name XML cannot carry is not used as the title. Boolean values read as IDS-Light reads them (`TRUE` and `1` are `true`). A value cell of `-`, `...`, `n/a`, `tbd` or `tbc` is no value, and a note says so (`NA` and `?` may be codes, so they stay values). Requirements whose names differ only in case stay separate, as IDS matches names by case. Rows sharing a specification name over different entities make one specification per entity, all with that name's description and IFC version, and a note says so. A blank or unrecognised IFC version, or a blank description, takes the value a later row gives. `@ifc-lite/ids` exports `ifcMeasureToXsdTypes`. In the viewer an `.xlsx` is checked and rebuilt before exceljs reads it; a chart sheet ahead of the first worksheet is skipped. A file past the size and count limits listed in the [IDS guide](https://ifclite.dev/docs/guide/ids/), or with ambiguous zip part names, is refused. Cells are read from their values (a formula's result, a hyperlink's text, an error as no value). A CSV's delimiter is the one whose header row names the most columns.

### Patch Changes

- [#13269](https://github.com/LTplus-AG/ifc-lite/pull/13269) [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f) Thanks [@louistrue](https://github.com/louistrue)! - Replace untyped `any` annotations with structural and ambient types across `server-client`, `export`, and `parser`, document an intentional catch swallow in `sdk`, and remove unused imports/locals across the touched packages.

- [#13625](https://github.com/LTplus-AG/ifc-lite/pull/13625) [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.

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

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13038](https://github.com/LTplus-AG/ifc-lite/pull/13038) [`2e626dd`](https://github.com/LTplus-AG/ifc-lite/commit/2e626ddaf3c8eecf72e39943fa7da7fb41099927) Thanks [@madsik](https://github.com/madsik)! - IDS: the words for a bounds restriction now name every facet it checks ([#13031](https://github.com/LTplus-AG/ifc-lite/issues/13031)). Which values pass or fail does not change.
  
  What changes:
  
  - `formatConstraint`, and with it `expectedValue` and `failureReason`: `xs:length`, `xs:minLength` and `xs:maxLength` read `exactly 2 characters`, `>= 5 characters` and `<= 3 characters`, where they read `any value`. A restriction with both inclusive bounds keeps its other facets: `between 0 and 10 and <= 1 fraction digits`, where it read `between 0 and 10`.
  - `getConstraintMismatchReason`: a text that breaks a length facet reads `"ABCD" (4 characters) must have at most 3 characters`, where it read `"ABCD" is not a valid number`. An inclusive bound is compared as the matcher compares it, without a 1e-6 tolerance, so a value just past it reads `-1e-7 must be >= 0`, where the reason was empty.
  - The translated descriptions (`checkedDescription`, and `describeConstraint` of `createTranslationService`) name every bound, the lower one first: `greater than 0 and less than 5`, where only the first bound was named. Lengths, digit counts and a facet that cannot be read have words in all five locales (`at most 3 characters long`, `at most 2 digits long`, `within a restriction that cannot be read (xs:maxLength="three")`), where they read `any value` in English. A count of 1 reads in the singular (`given to at most 1 decimal place`), and the facets that could be read are named before one that could not (`at least 0 and within a restriction that cannot be read (xs:maxInclusive="oops")`). The exported `en`, `de` and `fr` catalogues, and the `it` and `ru` ones, each gain eleven keys under `constraints.bounds`: `length`, `minLength`, `maxLength`, `totalDigits`, `fractionDigits`, the same five with `One` for a count of 1 (`lengthOne` and so on), and `unreadable`. No key is renamed or removed.
  
  What does not change:
  
  - A restriction with one bound, or with only a min and max pair (`between 0 and 10`), reads as before, in every locale.
  - The English expected value and reason for a facet that cannot be read.
  - The order of the English expected value (`<= 10 and > 6`).

- [#13416](https://github.com/LTplus-AG/ifc-lite/pull/13416) [`ae6d0a4`](https://github.com/LTplus-AG/ifc-lite/commit/ae6d0a4bfbad243141ac6995c90a82ab90cfc6de) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `@ifc-lite/ids` entity, property, and partOf IFC schema audit passes out of `audit/ifc-schema/index.ts` and remove escape hatches in `packages/ids` with no public API change.

- [#13474](https://github.com/LTplus-AG/ifc-lite/pull/13474) [`96b2db5`](https://github.com/LTplus-AG/ifc-lite/commit/96b2db5f61972f322d3064354de9a0db4c67f6c3) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `audit/structural/index.ts` and `facets/property-facet.ts` below the 400-line module budget by extracting `audit/structural/check-shape.ts` and `facets/property-facet-helpers.ts`.

- [#13534](https://github.com/LTplus-AG/ifc-lite/pull/13534) [`4e24376`](https://github.com/LTplus-AG/ifc-lite/commit/4e24376d3fc68d44bedb44c7487156467e2b6241) Thanks [@louistrue](https://github.com/louistrue)! - Extract facet and failure description helpers from `translation/service.ts` into `describe-facet.ts` and `describe-failure.ts` under 400 lines without changing exported APIs or runtime behavior.

- [#13500](https://github.com/LTplus-AG/ifc-lite/pull/13500) [`63c6987`](https://github.com/LTplus-AG/ifc-lite/commit/63c6987cd1465f3e4a54adb672a6d5084510bbeb) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `validation/validator.ts` into focused accessor caching and requirement evaluation modules below the 400-line module budget with no public API or behavior change.

- [#13626](https://github.com/LTplus-AG/ifc-lite/pull/13626) [`80dde27`](https://github.com/LTplus-AG/ifc-lite/commit/80dde2722663041473b7fa08deac023f8c575f33) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `xml-parser.ts` and `types.ts` into smaller modules below the 400-line ceiling with no public API changes.
- Updated dependencies [[`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`c217db8`](https://github.com/LTplus-AG/ifc-lite/commit/c217db88fc8b04ec8626b96fe2e7e462d371d434), [`50aaa75`](https://github.com/LTplus-AG/ifc-lite/commit/50aaa7596f32a494d99265a533259a9e92588c2b), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`4415ced`](https://github.com/LTplus-AG/ifc-lite/commit/4415ced1bed8ee0fd73cbe34d22e787f5e9a13cd), [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8), [`91f2417`](https://github.com/LTplus-AG/ifc-lite/commit/91f2417a3776dd8efc4b2341c818a9b28b3837c9), [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6), [`0604175`](https://github.com/LTplus-AG/ifc-lite/commit/0604175a04ff712ec7382f8475ee85083c11764b), [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`b07cdb6`](https://github.com/LTplus-AG/ifc-lite/commit/b07cdb68e0ea7be791f494e572e38e04e37f947e), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`7b676e7`](https://github.com/LTplus-AG/ifc-lite/commit/7b676e729a2077785ba76a0944f6f38970e7a88b), [`8be849f`](https://github.com/LTplus-AG/ifc-lite/commit/8be849f268b72a6d7b698f1d289a23556c84d34e), [`2a19b85`](https://github.com/LTplus-AG/ifc-lite/commit/2a19b85b871efddf36aace666d41e2a5af37477d), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`f64a15f`](https://github.com/LTplus-AG/ifc-lite/commit/f64a15f21c1ca687bfc19e472489598309759a1e), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61), [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`0babe61`](https://github.com/LTplus-AG/ifc-lite/commit/0babe613778a5f8d5948732b8e1d5d9bafa4e78a), [`4749f3f`](https://github.com/LTplus-AG/ifc-lite/commit/4749f3f5cae11a5c3868161524c137feaeb23f07)]:
  - @ifc-lite/parser@11.5.0
  - @ifc-lite/codegen@1.21.3
  - @ifc-lite/data@7.2.1
  - @ifc-lite/encoding@2.5.1
  - @ifc-lite/regex-guard@0.3.1

## 4.0.10

### Patch Changes

- Updated dependencies [[`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419)]:
  - @ifc-lite/parser@11.4.3

## 4.0.9

### Patch Changes

- [#12596](https://github.com/LTplus-AG/ifc-lite/pull/12596) [`bf4887c`](https://github.com/LTplus-AG/ifc-lite/commit/bf4887ccd151213a9e6d08e24f3a6fb3fde71dc7) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A property inside a material property set (`IfcMaterialProperties`, `IfcExtendedMaterialProperties`) that declares its own `Unit` now reports `unit`, `unitSiScale` and `unitSiOffset`, as a property in an ordinary property set does. IDS therefore compares such a value in its own unit instead of the project unit. Properties without an own unit are returned unchanged.
- Updated dependencies [[`bf4887c`](https://github.com/LTplus-AG/ifc-lite/commit/bf4887ccd151213a9e6d08e24f3a6fb3fde71dc7)]:
  - @ifc-lite/parser@11.4.2

## 4.0.8

### Patch Changes

- [#12425](https://github.com/LTplus-AG/ifc-lite/pull/12425) [`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102) Thanks [@louistrue](https://github.com/louistrue)! - Let viewer extension commands with `model.read` validate IDS XML against the active IFC model. The sandbox returns the validation report with overall counts and failing entity details.
- Updated dependencies [[`973dd61`](https://github.com/LTplus-AG/ifc-lite/commit/973dd61a7974e28902fe8d3004ac477cc88254ac)]:
  - @ifc-lite/parser@11.4.1

## 4.0.7

### Patch Changes

- Updated dependencies [[`aa3e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/aa3e7d9aecfd08eff2068f0118c4f1fbcb5a711b)]:
  - @ifc-lite/parser@11.4.0

## 4.0.6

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

## 4.0.5

### Patch Changes

- [#12153](https://github.com/LTplus-AG/ifc-lite/pull/12153) [`de44ef4`](https://github.com/LTplus-AG/ifc-lite/commit/de44ef4ee5e9aaee8452261029452bbd7e5217c8) Thanks [@madsik](https://github.com/madsik)! - IDS: a boolean inside a list or enumerated property value now matches the IDS boolean that names it ([#12076](https://github.com/LTplus-AG/ifc-lite/issues/12076)). This follows [#7543](https://github.com/LTplus-AG/ifc-lite/issues/7543), which did the same for a single value.
  
  An `IfcPropertyListValue` or `IfcPropertyEnumeratedValue` of IFCBOOLEAN members reached the facets as the STEP tokens `.T.` and `.F.`, so `true`, `false`, `1` and `0` matched none of them. The same boolean in an `IfcPropertySingleValue` matched. IfcTester matches both.
  
  What changes, for a list or enumerated value whose members are all IFCBOOLEAN, or all IFCLOGICAL:
  
  - `createDataAccessor(...).getPropertySets()` gives each `.T.` member as `true` and each `.F.` member as `false` in `values`, and the display `value` reads `true, false` instead of `.T., .F.`. A server-parsed store, whose data model writes `T` and `F`, gets the same.
  - A required or optional requirement with `true`, `false`, `1` or `0` now passes an element whose list holds that boolean. It failed every such element.
  - A prohibited requirement now fails such an element. It passed it.
  - A property applicability now selects such elements. It selected none of them.
  - An `xs:enumeration` that lists `true`, `false`, `1` or `0` matches the same way.
  - An `xs:enumeration` or `xs:pattern` that names the STEP token (`.T.`, `\.T\.`) no longer matches such a member. It never matched a single IFCBOOLEAN; a list member now gets the answer a single value gets for every value shape.
  - A failure message shows the members as `true, false`.
  
  What does not change:
  
  - An unknown IFCLOGICAL member (`.U.`) names no boolean and is kept as it is. It matches no boolean literal, and the property still has a value.
  - A single IFCBOOLEAN or IFCLOGICAL value, read as a boolean already.
  - Members of any other type, including a label whose text is `.T.` or `T`.
  - A list whose members do not share one type, which IFC does not allow (WR31), and a table: their members are kept as they are.

- [#12080](https://github.com/LTplus-AG/ifc-lite/pull/12080) [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242) Thanks [@louistrue](https://github.com/louistrue)! - Files declaring an IFC 4.4 draft schema (`IFC4X4_DEV_*`, `IFC4X4_PREVIEW_*`)
  now read as IFC4X3, the family 4.4 extends, instead of IFC4. TS and Rust share
  the rule and its parity vectors. The parser reports a `schema:` diagnostic for
  such files (a warning in the CLI), and re-export without conversion keeps the
  original `FILE_SCHEMA` token. An IDS `ifcVersion` spelled that way maps the
  same way. `schemaFromIdentifier` is now exported from `@ifc-lite/parser`.
- Updated dependencies [[`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242)]:
  - @ifc-lite/encoding@2.5.0
  - @ifc-lite/parser@11.2.0

## 4.0.4

### Patch Changes

- [#11230](https://github.com/LTplus-AG/ifc-lite/pull/11230) [`136e57c`](https://github.com/LTplus-AG/ifc-lite/commit/136e57c5344406699a0ae715cf34ecf1b85c4c37) Thanks [@louistrue](https://github.com/louistrue)! - IDS attribute facets can now find `GlobalId` through patterns and enumerations, and check the presence of `OwnerHistory`, `ObjectPlacement`, and `Representation` on parsed and newly created entities. The parser's `extractAllEntityAttributes` accepts `{ includeDisplaySkipped: true }` to include populated attributes that the default display extraction omits. ([#10543](https://github.com/LTplus-AG/ifc-lite/issues/10543))

- [#11231](https://github.com/LTplus-AG/ifc-lite/pull/11231) [`475783a`](https://github.com/LTplus-AG/ifc-lite/commit/475783a7941d4cf0b656214c8d702565e5de1b9d) Thanks [@louistrue](https://github.com/louistrue)! - Accept explicitly authored IDS specification names such as `Specification 3` and titles such as `Untitled IDS`. The audit now distinguishes XML-authored text from labels supplied by the parser for missing values. ([#10542](https://github.com/LTplus-AG/ifc-lite/issues/10542))
- Updated dependencies [[`136e57c`](https://github.com/LTplus-AG/ifc-lite/commit/136e57c5344406699a0ae715cf34ecf1b85c4c37), [`82ec67a`](https://github.com/LTplus-AG/ifc-lite/commit/82ec67a330192ed20395dedfbf3496a7e4d00fab)]:
  - @ifc-lite/parser@11.1.1

## 4.0.3

### Patch Changes

- [#11229](https://github.com/LTplus-AG/ifc-lite/pull/11229) [`8121dc1`](https://github.com/LTplus-AG/ifc-lite/commit/8121dc1f7a72090ac32f03f02cbf1e7643381007) Thanks [@louistrue](https://github.com/louistrue)! - Match IDS entity-name patterns and enumerations case-sensitively against uppercase IFC class names. This applies to entity facets, their IFC2X3 occurrence/type aliases, and the entity within a partOf facet. ([#10544](https://github.com/LTplus-AG/ifc-lite/issues/10544))

## 4.0.2

### Patch Changes

- Updated dependencies [[`6a43722`](https://github.com/LTplus-AG/ifc-lite/commit/6a437225a4dfc80e1110e1a6f46e02930b645561)]:
  - @ifc-lite/codegen@1.21.2

## 4.0.1

### Patch Changes

- Updated dependencies [[`659c6a0`](https://github.com/LTplus-AG/ifc-lite/commit/659c6a04b3f4f39ce749b03b8e3c6bee846aa043)]:
  - @ifc-lite/codegen@1.21.1

## 4.0.0

### Major Changes

- [#11553](https://github.com/LTplus-AG/ifc-lite/pull/11553) [`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9) Thanks [@louistrue](https://github.com/louistrue)! - `writeIdsXml` reports an error for optional `partOf` requirements, classification facets without a system, and optional or prohibited entity requirements. IDS 1.0 requires a classification system and treats every entity requirement as required.

### Patch Changes

- Updated dependencies [[`88804a7`](https://github.com/LTplus-AG/ifc-lite/commit/88804a7468612e15a47c0febe09faccc3761742b), [`2ee738e`](https://github.com/LTplus-AG/ifc-lite/commit/2ee738e50b0d37eed044b680811520349b110cc6), [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41), [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be), [`1933a79`](https://github.com/LTplus-AG/ifc-lite/commit/1933a79c74a9bc218d39241fdfe8eb719fb9d0d7), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16), [`1e418d8`](https://github.com/LTplus-AG/ifc-lite/commit/1e418d89a56aec65a0b771266de9c30133fbebeb), [`fd6e711`](https://github.com/LTplus-AG/ifc-lite/commit/fd6e711848eb8a1bb73ecacbab23ab796c0cdb90)]:
  - @ifc-lite/codegen@1.21.0
  - @ifc-lite/parser@11.1.0
  - @ifc-lite/data@7.1.0

## 3.5.2

### Patch Changes

- [#11167](https://github.com/LTplus-AG/ifc-lite/pull/11167) [`d5f096a`](https://github.com/LTplus-AG/ifc-lite/commit/d5f096a1bb97139e68fd9a35a9cc2f8d92c8e165) Thanks [@quotentiroler](https://github.com/quotentiroler)! - Importing `@ifc-lite/ids` no longer loads `@xmldom/xmldom`. The Node fallback for a missing `DOMParser` used to run as a top-level `await import()` whenever `process.versions.node` was set, which is also true in Cloudflare workerd, so any bundle that reached the IDS parser (including `@ifc-lite/sdk`) failed to load there unless a `DOMParser` placeholder was installed first. The fallback now loads on the first `parseIDS` call that needs it, through `process.getBuiltinModule`; parsing on Node behaves as before, and a runtime with neither a `DOMParser` nor Node reports why in the `IDSParseError` details.

- [#11484](https://github.com/LTplus-AG/ifc-lite/pull/11484) [`b899ebb`](https://github.com/LTplus-AG/ifc-lite/commit/b899ebbcd2e5d8f4a048bcb129448ba1ecd06c7e) Thanks [@petruconduraru](https://github.com/petruconduraru)! - IDS `partOf` now keeps `IfcRelAggregates` and `IfcRelNests` apart when a `relation` is given: a nested element no longer satisfies an `IfcRelAggregates` requirement, and an aggregated element no longer satisfies an `IfcRelNests` one. With no relation, both still count.
- Updated dependencies [[`f871ca3`](https://github.com/LTplus-AG/ifc-lite/commit/f871ca39f33775921e90647a6fad49f2e8b4f1a6)]:
  - @ifc-lite/parser@11.0.1

## 3.5.1

### Patch Changes

- Updated dependencies [[`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44), [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c)]:
  - @ifc-lite/parser@11.0.0

## 3.5.0

### Minor Changes

- [#10417](https://github.com/LTplus-AG/ifc-lite/pull/10417) [`3a08e6c`](https://github.com/LTplus-AG/ifc-lite/commit/3a08e6c2ee182a6e45741e7d1773a2e4bdc5b986) Thanks [@louistrue](https://github.com/louistrue)! - Record explicitly restricted IDS candidate populations in validation reports and portable report snapshots, preserving their scope independently of whole-model results.

### Patch Changes

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - In a bundle, loading `@ifc-lite/ids` no longer decodes the schema registries (In a bundle; an unbundled Node import still evaluates the exported table constants when their modules load.) The resource-classification predicate reads the parser's IFC4 and IFC4X3 registries, built on first use, instead of `@ifc-lite/codegen`'s identical copies, and the defined-type walk reads the IFC4 pin through `getSchemaRegistryForVersion`. Same answers; one decode of each schema per bundle.
- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`6cc7178`](https://github.com/LTplus-AG/ifc-lite/commit/6cc717869ad47c6fe540544a2ac3d5fb85fca8c0), [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`a3f3704`](https://github.com/LTplus-AG/ifc-lite/commit/a3f37041083ce2441d5bc38bdf55b6baaf22c84f), [`9a9b5b0`](https://github.com/LTplus-AG/ifc-lite/commit/9a9b5b035326bd70c0421588bf4a9a5db8d47323), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`7449ade`](https://github.com/LTplus-AG/ifc-lite/commit/7449ade0e8ea5f9d336bb173df4fb68281348ce0), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`42254b8`](https://github.com/LTplus-AG/ifc-lite/commit/42254b8676dda36be70b678924744b97f91c9ee8), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`e53841c`](https://github.com/LTplus-AG/ifc-lite/commit/e53841cc077c8567f3869a508459817c04ffbce7), [`07c3fd7`](https://github.com/LTplus-AG/ifc-lite/commit/07c3fd73b4b46e144ba477109e442d4686e090c4), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`f6d9905`](https://github.com/LTplus-AG/ifc-lite/commit/f6d9905e0b7b1f94ae467e57c3b9b53b8baf3637), [`a1a7d46`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7d46abf4b1c795c735a8d211503ae0f0c6486), [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0), [`5a505d8`](https://github.com/LTplus-AG/ifc-lite/commit/5a505d8580cff60b8eddc7b7f3975bf66c80283e), [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`d6729e3`](https://github.com/LTplus-AG/ifc-lite/commit/d6729e3cf2e9b5fd3bafc8a15371e9eb4f3ad968), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`067829c`](https://github.com/LTplus-AG/ifc-lite/commit/067829cb713fe5eea47e89ed9341ed7db768f180), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69), [`180c3f9`](https://github.com/LTplus-AG/ifc-lite/commit/180c3f9d7f132a7a23f1980b17a124c8c47724f3), [`d02a0a0`](https://github.com/LTplus-AG/ifc-lite/commit/d02a0a014ceba83c105c1b3d8281f99b1f75d836), [`3909896`](https://github.com/LTplus-AG/ifc-lite/commit/390989671617e681fbd650ca0b2fc0e2d381337f), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4), [`edb8173`](https://github.com/LTplus-AG/ifc-lite/commit/edb8173bdf50262ae99376294dc6034cc486077a), [`1ec41c0`](https://github.com/LTplus-AG/ifc-lite/commit/1ec41c05b5e3a6d4f23ac7805aa8823d16d0a643), [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8), [`644894b`](https://github.com/LTplus-AG/ifc-lite/commit/644894bf2b43ec77ecd831906202af25a0602dc9), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`e734ba2`](https://github.com/LTplus-AG/ifc-lite/commit/e734ba2a5b473ec53e3ecff8577ed359f04bb82b), [`ac3bd46`](https://github.com/LTplus-AG/ifc-lite/commit/ac3bd46369194735cee6abc6a304abe967a7c2ea)]:
  - @ifc-lite/codegen@1.20.0
  - @ifc-lite/data@7.0.0
  - @ifc-lite/parser@10.0.0

## 3.4.4

### Patch Changes

- Updated dependencies [[`f7330db`](https://github.com/LTplus-AG/ifc-lite/commit/f7330db71ccf3b3bce6cf690fe17b2660827c650)]:
  - @ifc-lite/parser@9.9.0

## 3.4.3

### Patch Changes

- [#8315](https://github.com/LTplus-AG/ifc-lite/pull/8315) [`2986934`](https://github.com/LTplus-AG/ifc-lite/commit/298693424041c38f0a44433e770e0b3e75b101ec) Thanks [@louistrue](https://github.com/louistrue)! - IDS: a missing property-set failure now names the required set (or its pattern/enumeration) instead of the literal `propertySet` when the entity has other property sets ([#8306](https://github.com/LTplus-AG/ifc-lite/issues/8306)). Constraint names are no longer quoted twice in failure reasons and requirement descriptions in any locale: `Property set "Pset_X" not found` instead of `Property set ""Pset_X"" not found`, and `Property "Pset_WallCommon.FireRating" must exist` instead of `Property ""Pset_WallCommon"."FireRating"" must exist`.
  
  The exported `en`/`de`/`fr` catalogues and `TranslationService.t()` are unchanged: the service renders its own descriptions from an internal copy of the catalogue with the constraint slots unquoted, since it passes constraint descriptions that carry their own quotes.
  
  `IDSFailureDetail.field` for `PSET_MISSING`, `PROPERTY_MISSING` and `ATTRIBUTE_MISSING` is now the bare name the facet requires (`Pset_WallCommon`, not `"Pset_WallCommon"`), as the field's documentation always said. It is the constraint description only when the facet names a pattern or enumeration, and then it equals `expected`.

## 3.4.2

### Patch Changes

- Updated dependencies [[`1764bb8`](https://github.com/LTplus-AG/ifc-lite/commit/1764bb8a4658d3f7f00db1f651f6fb248aa53135), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`934eb31`](https://github.com/LTplus-AG/ifc-lite/commit/934eb3192eaf6fa3ea685f4e7bdac1c5dba3f622)]:
  - @ifc-lite/codegen@1.19.1
  - @ifc-lite/data@6.4.0
  - @ifc-lite/parser@9.8.0

## 3.4.1

### Patch Changes

- Updated dependencies [[`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042)]:
  - @ifc-lite/data@6.3.1
  - @ifc-lite/parser@9.7.0

## 3.4.0

### Minor Changes

- [#7978](https://github.com/LTplus-AG/ifc-lite/pull/7978) [`3addab1`](https://github.com/LTplus-AG/ifc-lite/commit/3addab1d31256dc592845f028a11269a8cca39b4) Thanks [@andhxl](https://github.com/andhxl)! - Add Russian (`ru`) translations for IDS validation messages and the IDS Authoring changelog. The Viewer uses its selected language for IDS checks and authoring, including checks run from Flow.

### Patch Changes

- Updated dependencies [[`c9ec1a0`](https://github.com/LTplus-AG/ifc-lite/commit/c9ec1a0886c7c1ea18ec86d34f19c3252a15c5f0), [`8e7a04c`](https://github.com/LTplus-AG/ifc-lite/commit/8e7a04c3e8834ca8eca2719846823fafe72c00b5), [`932c7db`](https://github.com/LTplus-AG/ifc-lite/commit/932c7db80a485ee877ca7cbd4b3fee140825726a), [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`bbb5694`](https://github.com/LTplus-AG/ifc-lite/commit/bbb5694a7404dcfad2a385caf7c341f0e456b3ee), [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`ab3857f`](https://github.com/LTplus-AG/ifc-lite/commit/ab3857fc91b9aa7a2be2b566816f866e8d11a805), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`d283e9d`](https://github.com/LTplus-AG/ifc-lite/commit/d283e9d0bf72f6ee691220d84303d69f5d6d116e), [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7), [`c6d6eee`](https://github.com/LTplus-AG/ifc-lite/commit/c6d6eeeba624694e435f93a86ca35ad882cf1419)]:
  - @ifc-lite/codegen@1.19.0
  - @ifc-lite/parser@9.6.0
  - @ifc-lite/data@6.3.0
  - @ifc-lite/encoding@2.4.0

## 3.3.6

### Patch Changes

- Updated dependencies [[`cee54c8`](https://github.com/LTplus-AG/ifc-lite/commit/cee54c8aed396f7425907962873be4343d956d37)]:
  - @ifc-lite/parser@9.5.1

## 3.3.5

### Patch Changes

- [#7564](https://github.com/LTplus-AG/ifc-lite/pull/7564) [`d0959ba`](https://github.com/LTplus-AG/ifc-lite/commit/d0959ba302c25300065b40c49d54c2bd9059be56) Thanks [@madsik](https://github.com/madsik)! - An IDS boolean written as `1` or `0` now matches the boolean it names ([#7543](https://github.com/LTplus-AG/ifc-lite/issues/7543)). `1` names true and `0` names false.
  
  IDS 1.0 (`Documentation/DataTypes.md`) and XML Schema Part 2 (3.2.2.1) list `true`, `false`, `1` and `0` as boolean values. `auditIDSDocument` already accepted all four. The checker took only `true` and `false`, so a `1` or `0` matched nothing. That held for a `simpleValue` and for a value listed in an `xs:enumeration`.
  
  What changes, for a `1` or `0` checked against a stored boolean (an IFCBOOLEAN or IFCLOGICAL property value, or a boolean attribute such as `IfcTask.IsMilestone`):
  
  - A required or optional requirement now passes an element whose value is the boolean the literal names. It failed that element.
  - A prohibited requirement now fails such an element. It passed it.
  - A property or attribute applicability now selects such elements. It selected none of them.
  - `matchConstraint` returns `true` for `1` against `true` and for `0` against `false`. It returned `false`.
  - Matching does not read an enumeration's `base`, as it already did not for numbers. So a `1` listed under `xs:string` or `xs:integer` also matches a stored `true`. IfcTester does the same.
  - `getConstraintMismatchReason` changes for an enumeration that lists `1` or `0` and holds another facet of the same restriction, such as an `xs:length`. When the list matches the stored boolean, the reason now comes from the other facet. It came from the list. A parsed IDS puts an `xs:pattern` first. For a value the pattern rejects, the reason is the pattern's, as before.
  - IFC Lite reads IFCLOGICAL as xs:boolean, so an IFCLOGICAL property follows the same rule. IDS 1.0 maps IFCLOGICAL to xs:string.
  
  How: one table of the four literals now serves three places. They are the boolean comparison, the audit, and the facets' first check that a literal can be read as the value's data type.
  
  What does not change:
  
  - The audit gives the same answers.
  - `TRUE`, `True` and other forms outside the four never match a stored boolean.
  - `1` and `0` do not match a stored text that reads `true` or `false`, such as an IFCLABEL.
  - A number is still compared as a number.
  - An `xs:pattern` is still matched against the text `true` or `false`.

- [#7563](https://github.com/LTplus-AG/ifc-lite/pull/7563) [`ed3ac24`](https://github.com/LTplus-AG/ifc-lite/commit/ed3ac2488cce5cc1b0fd6f5d24bbed54e3db653c) Thanks [@madsik](https://github.com/madsik)! - IDS now sees the quantity sets a type object holds ([#7542](https://github.com/LTplus-AG/ifc-lite/issues/7542)). `IfcTypeObject.HasPropertySets` lists `IfcElementQuantity` sets beside `IfcPropertySet`s, and IDS treats a quantity set as a property set. The bridge read only the type's property sets. So a requirement such as `Qto_WallBaseQuantities.Length` met only by the `IfcWallType` failed on its walls, with the set reported missing. A property applicability on that quantity left those walls out. The same requirement on the type object itself failed. Now:
  
  - An occurrence inherits its type's quantity sets on both parse paths. These are the source-backed reader, and on a server-parsed store the quantity table under the type's id. They are converted to SI with the occurrence's project units, or with the quantity's own `Unit`.
  - The occurrence's own quantity of the same name wins. An occurrence set of the same name gains the type's other quantities. This is the per-item rule type property sets already follow.
  - On a source-backed store, a type object checked directly reports its own quantity sets too. A server-parsed store already listed them under the type's own id. One exception: a type that also has a set attached through `IfcRelDefinesByProperties` reports only that set on itself. Its property sets already behave this way, so that is left to a separate issue.
  - A type quantity set named like one of the type's property sets adds the quantities that set lacks. The property set keeps a same-named item. Before, the quantity set was not read at all. Listed as a second set, each set would fail the other's requirements. This holds when an occurrence inherits them, and for a type object checked directly on a source-backed store.
  - A quantity set attached to a type through `IfcRelDefinesByProperties` is inherited too, as property sets attached that way already were. IFC2X3 and IFC4 forbid that attachment. An IFC2X3 type is not an `IfcObject`, and IFC4 has the rule `NoRelatedTypeObject`.
  
  Corrections (`propertyValueToRaw` in `@ifc-lite/ids/bridge`, and an in-memory override through `createDataAccessor`'s `propertyOverlay`):
  
  - One rule now sets the unit of a correction. The viewer writes a correction through `MutablePropertyView.setProperty`. That edits in place a property the entity's own property sets hold. For any other entry it writes a new property with no unit. So a correction to such an entry is written and read back in the entity's project unit, not in the entry's own `Unit`. These entries are every quantity and every entry inherited from the type. Every quantity means the occurrence's own, an inherited one, and a type object's own.
  - This changes two existing cases. A correction to an inherited property with its own `Unit` was converted into that unit (since [#7395](https://github.com/LTplus-AG/ifc-lite/issues/7395)). So was a correction to an occurrence's own quantity with its own `Unit`. In both, the exported file was off by that unit's factor.
  - A property an entity holds in its own property set keeps its own `Unit` for a correction, as before ([#7395](https://github.com/LTplus-AG/ifc-lite/issues/7395)). The viewer edits that property in place.
  - A second override of the same entry also reads in the project unit.
  - An override of an inherited quantity, or of a quantity of a type object checked directly, now updates that quantity, converted by its measure type. Before, it did not find the quantity. Where the entity had no set of that name, it added a new set holding only that quantity. Where the occurrence had its own set of that name, it added the quantity to that set. Both converted by the override's `dataType`, and left the value as written when it had none.
  - An override that deletes an inherited quantity now removes it. The set stays with no items, as it does for a deleted inherited property. So a requirement on that quantity fails with `PROPERTY_MISSING`, where before it failed with `PSET_MISSING`.
  - `propertyValueToRaw` now finds these quantities. Without a `dataType` it converts by the quantity's measure type. Before, it returned the value unchanged. With a `dataType` the result for these quantities is unchanged.

## 3.3.4

### Patch Changes

- [#7551](https://github.com/LTplus-AG/ifc-lite/pull/7551) [`4a5e545`](https://github.com/LTplus-AG/ifc-lite/commit/4a5e545761859432c7dcbfa31df7f499ed1673ec) Thanks [@madsik](https://github.com/madsik)! - An entity facet whose name lists the same class more than once (an `xs:enumeration` such as IFCWALL, IFCWALL) now selects each entity once ([#7537](https://github.com/LTplus-AG/ifc-lite/issues/7537)). Before, the class's ids were collected once per listed value, so every instance was a candidate twice. For such a list:
  
  - `applicableCount`, `passedCount` and `failedCount` count each entity once. So do the report summary's totals, `summary.overallPassRate` and the totals reported through `onProgress`.
  - `entityResults` holds one row per entity, so `createBCFFromIDSReport` in `@ifc-lite/bcf` writes one topic per failing entity.
  - A prohibited specification fails each entity once.
  - `minOccurs` and `maxOccurs` are checked against the distinct count: three walls now fail `minOccurs="4"` and pass `maxOccurs="5"`.
  - Repeats no longer use up `maxEntities`. With IFCWALL, IFCWALL, IFCDOOR and a limit of 4, one wall was checked twice and the door never; now the door is checked.
  - `passRate` changes where the doubling skewed it: when classes were repeated unevenly (a repeated class beside a once-listed one), when `maxEntities` cut the doubled list, or when a cardinality verdict flips.
  - The exported `filterByEntityFacet` and `filterByFacet` return each id once, in first-listed order. This also holds when a repeat differs only in letter case, or when an accessor's type lists overlap. They still return every id, however many there are, as before.
  
  A list of distinct classes returns the same ids in the same order as before, as long as each id appears once in the accessor's type lists. That holds for `createDataAccessor` on a file whose instance names are unique. On a file that declares an instance name twice, such a list now counts that entity once, while a simple value and a pattern still count it twice. A simple value, an `xs:pattern` and the IFC2X3 path that scans every entity when a listed class is an alias are unchanged.

## 3.3.3

### Patch Changes

- [#7490](https://github.com/LTplus-AG/ifc-lite/pull/7490) [`eb1a1ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb1a1ce20f80c0b5a71fc73f4e4d25043997db6d) Thanks [@madsik](https://github.com/madsik)! - One specification that throws no longer ends the whole `validateIDS` run ([#7482](https://github.com/LTplus-AG/ifc-lite/issues/7482)). Only a rejected `xs:pattern` (`UnsafeRegexPatternError`) used to be caught per specification; any other error rejected the run and discarded every other specification's verdict. Now an error from evaluating a specification fails that specification with `error: "Specification could not be evaluated: <reason>"`, as a rejected pattern always did (a thrown value that cannot be converted to text, such as `Object.create(null)`, is named by its kind, so formatting the reason can never end the run), and the other specifications are reported, as `runRuleSet` in `@ifc-lite/rules` already does. A host's cancellation (anything thrown with the name `AbortError`, including an object or function abort reason from `signal.throwIfAborted()`) and an exception thrown by the host's own `onProgress` callback end the run, so a host callback failure is never reported as a specification verdict. One callback case changes: on the previous release, an `UnsafeRegexPatternError` thrown by the host's own `onProgress` while a specification validated was caught as that specification's evaluation error (the catch tested only the class, not where the error came from), so each specification it reached was reported as failed with the host's message and the run went on; it now ends the run with the original exception, like any other callback exception. A genuinely rejected IDS pattern still fails only its own specification. The applicability property index that the specifications of a run share now marks an entity as indexed only once its property sets are folded in, so an entity whose sets could not be read is not silently left out of a later specification. A specification with `error` set is an evaluation error, not a `fail` verdict: the buildingSMART corpus, preview, writer round-trip and IfcTester parity tests, the conformance and AI-eval scorers, and `ifc-lite delivery` (whose IDS check now reports `error`, with `erroredSpecifications` and the reasons, as its rules check already does) all treat it so.

## 3.3.2

### Patch Changes

- [#7488](https://github.com/LTplus-AG/ifc-lite/pull/7488) [`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update the n3 runtime dependency in @ifc-lite/semantic and the optional @tauri-apps/api dependency in @ifc-lite/geometry. Refresh happy-dom development dependencies in @ifc-lite/bcf, @ifc-lite/embed-sdk and @ifc-lite/ids, and the @anthropic-ai/sdk development dependency in @ifc-lite/ids-agent.

- [#7483](https://github.com/LTplus-AG/ifc-lite/pull/7483) [`f221e64`](https://github.com/LTplus-AG/ifc-lite/commit/f221e64e0bc1829ccf5271b3fd1deb877d9cc2d3) Thanks [@madsik](https://github.com/madsik)! - An entity facet whose name lists several classes (`xs:enumeration`) no longer throws a RangeError when a listed class has more than about 125,000 instances. Its candidates were collected by spreading each class's ids as call arguments, which exceeds the engine's stack, so `validateIDS` rejected and returned no result for the whole document ([#7481](https://github.com/LTplus-AG/ifc-lite/issues/7481)).
- Updated dependencies [[`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e), [`e8d3d6c`](https://github.com/LTplus-AG/ifc-lite/commit/e8d3d6cf23aee7ed529d884c7c4f4a21cf6b50d3)]:
  - @ifc-lite/parser@9.5.0

## 3.3.1

### Patch Changes

- Updated dependencies [[`10825f8`](https://github.com/LTplus-AG/ifc-lite/commit/10825f80a10a5fe2e7e8622f9e51b5fede830219), [`7754c19`](https://github.com/LTplus-AG/ifc-lite/commit/7754c19b41179e4fde123e7427cea29fbb36aa89)]:
  - @ifc-lite/parser@9.4.0

## 3.3.0

### Minor Changes

- [#7153](https://github.com/LTplus-AG/ifc-lite/pull/7153) [`8b7e292`](https://github.com/LTplus-AG/ifc-lite/commit/8b7e29257c2ab04d7831751c2d998ad73f52b1a7) Thanks [@louistrue](https://github.com/louistrue)! - IDS 1.1 preview (unstable, opt-in). `parseIDS`, `writeIdsXml`, `validateIDS` and `auditIDSDocument` take `preview: { ids11: true }` to read, write, evaluate and audit candidate features of the unreleased IDS 1.1, each tied to its buildingSMART/IDS issue: `uri` on applicability facets ([#188](https://github.com/LTplus-AG/ifc-lite/issues/188), [#251](https://github.com/LTplus-AG/ifc-lite/issues/251)), `instructions` on applicability facets ([#154](https://github.com/LTplus-AG/ifc-lite/issues/154)), attribute, property, classification and material facets nested in `partOf` that the related element must satisfy ([#379](https://github.com/LTplus-AG/ifc-lite/issues/379), draft [#380](https://github.com/LTplus-AG/ifc-lite/issues/380)), a duplicate specification identifier warning ([#339](https://github.com/LTplus-AG/ifc-lite/issues/339)) and the [#418](https://github.com/LTplus-AG/ifc-lite/issues/418) tolerance candidate (inclusive bounds rounded to 15 decimals). Without the flag nothing changes: every buildingSMART IDS 1.0 corpus file writes byte for byte as before, and a document that uses a 1.1 feature makes the writer and validator throw `IDS11PreviewRequiredError` instead of being silently downgraded. New exports: `IDS11_PREVIEW_FEATURES`, `findIds11Features`, `IDS11PreviewRequiredError` and the `IDSPreviewFlags`, `ParseIDSOptions`, `IdsXmlWriteOptions` types. New audit codes `I_IDS11_PREVIEW_FEATURE` and `W_IDS11_IDENTIFIER_DUPLICATE` are raised only under the preview.

- [#7171](https://github.com/LTplus-AG/ifc-lite/pull/7171) [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0) Thanks [@louistrue](https://github.com/louistrue)! - Two new `auditIDSDocument` codes. `E_IFC_ENTITY_CASE`: an entity name written other than in upper case (`IfcWall` instead of `IFCWALL`), which names no class in IDS. `E_IFC_ENTITY_IMPOSSIBLE`: an entity requirement whose classes (by simple value, enumeration or pattern) never include a class the applicability selects, so every applicable element fails; IDS entity facets match the exact class, so `IFCWALL` required of `IFCWALLSTANDARDCASE` is reported. Five more `invalid-` cases of the buildingSMART IDS corpus are detected (25 of 27).

- [#7147](https://github.com/LTplus-AG/ifc-lite/pull/7147) [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d) Thanks [@louistrue](https://github.com/louistrue)! - `parseIDS` now reads the IDS 1.0 `@uri` of property, classification and material facets in requirements (blank values are dropped), so a bSDD class or property reference survives a default parse/`writeIdsXml` round trip. In applicability `@uri` stays an IDS 1.1 preview feature, read and written only with `preview: { ids11: true }`.

- [#7168](https://github.com/LTplus-AG/ifc-lite/pull/7168) [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc) Thanks [@louistrue](https://github.com/louistrue)! - Export the IFC2X3 occurrence/type mapping lookup from `@ifc-lite/ids` as `ifc2x3TypeMappingForAlias`. The `@ifc-lite/ids-authoring` grounding gate now uses it, so an IFC2X3 entity facet that names an IFC4 class such as `IfcAirTerminal` is accepted like the audit accepts it, and its predefined type is checked against the mapped type object (`IfcAirTerminalType`).

- [#7171](https://github.com/LTplus-AG/ifc-lite/pull/7171) [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0) Thanks [@louistrue](https://github.com/louistrue)! - Add an Italian (`it`) catalogue for IDS validation reports: `createTranslationService('it')`, and `SupportedLocale` now includes `'it'`. Every locale is now tested to carry every English key with the same placeholders.

- [#7144](https://github.com/LTplus-AG/ifc-lite/pull/7144) [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f) Thanks [@louistrue](https://github.com/louistrue)! - Export `IFC2X3_MAPPED_ALIASES`, the IFC4 class names an IFC2X3 entity facet may use through buildingSMART's occurrence/type mapping table, so authoring tools can tell such names apart from names that do not exist in IFC2X3.

- [#7428](https://github.com/LTplus-AG/ifc-lite/pull/7428) [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7) Thanks [@louistrue](https://github.com/louistrue)! - IDS property requirements now compare more measure values in SI, as IDS 1.0 requires. A type object's own property sets, and the measure attributes of predefined property sets such as `IfcDoorLiningProperties.LiningDepth`, now take the project unit like any other property. Measures outside length, area and volume now take their declared project unit as well: plane angle (degrees to radians), thermodynamic temperature (Celsius to kelvin, offset included), mass, time, force, power and the other dimensioned measures. A temperature with its own Celsius unit is converted too. Members of an `IfcPropertyTableValue`, or of a list that mixes types, are each converted by their own type. Previously every number got an extra length-scaled copy, so a raw millimetre value, or a scaled `IfcReal`, could satisfy a requirement. The parser reports these member types as `valueDataTypes`. An in-session correction to a property that declares its own `Unit` is now written and read back in that unit rather than the project's.

- [#7151](https://github.com/LTplus-AG/ifc-lite/pull/7151) [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a) Thanks [@louistrue](https://github.com/louistrue)! - `generatePatternExamples(pattern)` returns example strings that match an XSD pattern and near misses that do not, each checked with the same `matchConstraint` validation uses. A pattern the ReDoS guard refuses is reported as unsupported, with the reason, instead of getting examples.

- [#7411](https://github.com/LTplus-AG/ifc-lite/pull/7411) [`25a8f4c`](https://github.com/LTplus-AG/ifc-lite/commit/25a8f4c7f4dd7633cf5b082ab77525c054022dcd) Thanks [@louistrue](https://github.com/louistrue)! - IDS restriction bounds (`xs:minInclusive`, `xs:maxInclusive`, `xs:minExclusive`, `xs:maxExclusive`) are now read and compared by the restriction's `@base` instead of with `parseFloat` ([#7399](https://github.com/LTplus-AG/ifc-lite/issues/7399)). A date range such as `[2024-01-01, 2024-03-31]` no longer collapses to `[2024, 2024]` and passes `2024-12-31`, and a malformed bound such as `"6,5"` under `xs:double` is no longer read as `6`.
  
  - Numeric bases accept a bound only when its whole text is in the base's lexical space (`xs:integer` and its derivations take no fraction). Values are compared only when their whole text is numeric, so `"5 m"` or `"2024-01-01"` no longer meet a numeric bound by their prefix.
  - `xs:date`, `xs:dateTime` and `xs:time` bounds compare as points on the time line, normalised to UTC, with XSD's ±14:00 rule for a value without a time zone. `xs:duration` bounds use XSD's partial order. Where XSD leaves a pair unordered, the value is not accepted. These bounds are exposed on the new `IDSBoundsConstraint.temporalBounds` field as their lexical text; the numeric `min*`/`max*` fields stay unset for them.
  - A bound outside its base's lexical space fails the restriction closed, and the audit reports it as `E_RESTRICTION_FACET_UNPARSEABLE`, naming the base. Length and digit-count facets are read as whole non-negative integers too. The audit also flags inverted date, time and duration bounds.
  - `@ifc-lite/rules`: `writeIdsXml` writes date, time and duration bounds back as written, and `idsToRuleSet` refuses them with a named reason.

- [#7171](https://github.com/LTplus-AG/ifc-lite/pull/7171) [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0) Thanks [@louistrue](https://github.com/louistrue)! - `writeIdsXml(doc, fmt?)` takes an `IdsXmlFormat`: `indent` (spaces or a tab), `newline` (`\n` or `\r\n`) and `canonical`, which writes applicability facets in the `ids.xsd` sequence and `ifcVersion` tokens in schema order so the same checks always give the same bytes. Writing is idempotent across the buildingSMART corpus. The writer now also writes every `info` field (copyright, version, author, date, purpose, milestone), writes `IFC4X3` as the IDS 1.0 token `IFC4X3_ADD2`, and refuses a voids-only or fills-only `partOf` relation, which IDS 1.0 cannot express. `parseIDS` recognises the upper-case `ids.xsd` relation tokens (`IFCRELAGGREGATES`, …) and no longer echoes them as `rawRelation`.

- [#7171](https://github.com/LTplus-AG/ifc-lite/pull/7171) [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0) Thanks [@louistrue](https://github.com/louistrue)! - Export `writeIdsXml`, the IDS 1.0 writer (moved here from `@ifc-lite/rules`, ADR-005; [#6915](https://github.com/LTplus-AG/ifc-lite/issues/6915)). It writes property `dataType`, `partOf` facets (upper-case XSD relation token, related entity required), requirement `instructions` and every constraint shape the parser produces: string-length and digit restrictions (`xs:length` / `xs:minLength` / `xs:maxLength` / `xs:totalDigits` / `xs:fractionDigits`) and conjunctive restrictions (a pattern, enumeration and bounds in one `xs:restriction`); bounds on `xs:decimal` and the integer bases are written without an exponent. Constraint parts with no valid IDS 1.0 form (unparseable bounds, two patterns or two enumerations that one restriction would OR, siblings with different bases, a bounds restriction without any facet) are refused with an error instead of being written as a weaker check. Line breaks and tabs in attribute values (such as multi-line `instructions`) are written as character references so they read back unchanged, and a control character XML 1.0 cannot carry is refused with the element or attribute it is in. Every pass/fail case of the vendored buildingSMART IDS corpus (all 307) reads back with the same specifications and gives the same verdict.

- [#7410](https://github.com/LTplus-AG/ifc-lite/pull/7410) [`7870162`](https://github.com/LTplus-AG/ifc-lite/commit/78701623e2f44677a6cb9e3b40072f90a75c74ab) Thanks [@louistrue](https://github.com/louistrue)! - IDS `xs:pattern` facets now follow XML Schema regex rules for four constructs that gave wrong results. A negated escape inside a class (`[\W]`, `[\I]`, `[\C]`, `[\S]`) and Unicode block escapes (`\p{IsBasicLatin}` and every other block XML Schema names) are now evaluated exactly. Before, they matched any character, so every value passed. `\-` is a literal hyphen, and `^` and `$` are literal characters because XML Schema patterns have no anchors. A `^` at the very start and a `$` at the very end are still read as anchors, so the common `^.*$` keeps working. Before, `\p{L}+\-1` and `US$?` failed every value. `\w`, `\s` and `.` now match exactly what XML Schema defines. `\w` now also covers symbols and combining marks, and `\s` no longer covers non-breaking or other Unicode spaces. A pattern that still cannot be evaluated exactly, such as an unknown block name or an escape XML Schema does not define, now fails its specification with a message naming the construct instead of passing every value silently. This includes Unicode property names that JavaScript knows but XML Schema does not, such as `\p{Emoji}`. A direct `matchConstraint` call on such a pattern now throws `UnsafeRegexPatternError`, the same error it already threw for unsafe patterns and unclosed class subtraction.

### Patch Changes

- [#7171](https://github.com/LTplus-AG/ifc-lite/pull/7171) [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0) Thanks [@louistrue](https://github.com/louistrue)! - `auditIDSDocument` checks an attribute `<value>` against the attribute's own XSD type on the applicability entity, also when the attribute name is a pattern or an enumeration: a simple value that is no literal of that type (`FALSE` for `IfcTask.IsMilestone`, `42.0` for `IfcStairFlight.NumberOfRisers`, `42,3` for a real) is `E_RESTRICTION_VALUE_MISMATCH`, and a restriction on an incompatible base (an `xs:string` pattern on a real-valued attribute) is `E_RESTRICTION_BASE_MISMATCH`. Eight more `invalid-` cases of the buildingSMART IDS corpus are detected (20 of 27).

- [#7171](https://github.com/LTplus-AG/ifc-lite/pull/7171) [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0) Thanks [@louistrue](https://github.com/louistrue)! - `auditIDSDocument` now checks every facet family of a conjunctive `xs:restriction` (a pattern, enumeration and bounds together), not only the first: an inverted bound, an inverted length range, an unparseable bound or an enumeration value outside the base in a later family is reported, at `….value.and[N]`. A bounds restriction holding only `xs:totalDigits` / `xs:fractionDigits` is no longer reported as empty.

- [#7171](https://github.com/LTplus-AG/ifc-lite/pull/7171) [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0) Thanks [@louistrue](https://github.com/louistrue)! - `auditIDSDocument` no longer reports errors on conforming IDS documents that use user-defined predefined types (any value is valid when the entity's enum has `USERDEFINED`; it is matched against `ObjectType` / `ElementType` / `ProcessType`), IFC2X3 entities from the IDS occurrence/type mapping table (such as `IFCAIRTERMINAL`, checked through `IfcAirTerminalType`), or a classification on an IFC4 resource such as `IfcMaterial`. Every pass and fail case of the buildingSMART IDS corpus now audits without errors (18 did not).

- [#7171](https://github.com/LTplus-AG/ifc-lite/pull/7171) [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0) Thanks [@louistrue](https://github.com/louistrue)! - `auditIDSDocument` reports a prohibited specification (`maxOccurs="0"`) that has requirements (`E_CARDINALITY_INVALID`), and a `predefinedType` on an entity that has no PredefinedType in that IFC version, neither on itself nor on its type object, such as IFC2X3's `IfcInventory` (`E_IFC_PREDEF_TYPE_INVALID`; IFC2X3 occurrences like `IfcWall` are checked against their type object's predefined types). The audit now rejects all 27 `invalid-` cases of the buildingSMART IDS corpus and reports no error on any of its 307 pass and fail cases.

- [#7171](https://github.com/LTplus-AG/ifc-lite/pull/7171) [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0) Thanks [@louistrue](https://github.com/louistrue)! - `auditIDSDocument` reports a property `<simpleValue>` that is not a literal of the property `dataType`'s XSD type (`E_RESTRICTION_VALUE_MISMATCH`): an upper-case boolean (`FALSE`), an integer written with a decimal point (`42.0`, `42.`), or a number with a decimal comma (`42,3`). Such a value can never equal a real one. Six more `invalid-` cases of the buildingSMART IDS corpus are detected (12 of 27).

- [#7439](https://github.com/LTplus-AG/ifc-lite/pull/7439) [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73) Thanks [@louistrue](https://github.com/louistrue)! - Resolve `IfcConversionBasedUnitWithOffset` (a degree Fahrenheit over kelvin) with its `ConversionOffset`: `ResolvedUnit`, `ExplicitPropertyUnit` and `ExtractedProperty` gain an optional additive SI offset (`siOffset` / `unitSiOffset`), and IDS validation converts such temperatures to kelvin, offset included (68 °F is 293.15 K), for a project unit and for a property's own unit.

- [#7424](https://github.com/LTplus-AG/ifc-lite/pull/7424) [`f95a559`](https://github.com/LTplus-AG/ifc-lite/commit/f95a559719c9131cc6ae69ee880b46caf585538f) Thanks [@louistrue](https://github.com/louistrue)! - IDS property requirements now compare a property or quantity that declares its own `Unit` in SI, using that unit rather than the project's unit assignment. For example, `IFCPROPERTYSINGLEVALUE('Wall Thickness',$,IFCLENGTHMEASURE(100.),[#9](https://github.com/LTplus-AG/ifc-lite/issues/9))` with `[#9](https://github.com/LTplus-AG/ifc-lite/issues/9)` a millimetre unit, in a metre project, now satisfies a requirement of `0.1` instead of being compared as 100 m. This covers instance, type-inherited and material property sets, list values and `IfcElementQuantity` quantities. A value whose own unit cannot be resolved is left as written rather than rescaled by the project factor. Temperature and monetary measures keep their raw value.

- [#7425](https://github.com/LTplus-AG/ifc-lite/pull/7425) [`fd30c8f`](https://github.com/LTplus-AG/ifc-lite/commit/fd30c8fac106ad06bae5869169377165ebfc8216) Thanks [@louistrue](https://github.com/louistrue)! - A partOf facet without a `relation` now follows every part-of relation, recursively, as IDS 1.0 specifies ([#7401](https://github.com/LTplus-AG/ifc-lite/issues/7401)). The parser used to read a missing relation as IfcRelContainedInSpatialStructure, so a mullion aggregated into a curtain wall failed `partOf IFCCURTAINWALL`, and the audit reported the IDS manual's own example as `E_IFC_PARTOF_ENTITY`. The parsed facet now carries `anyRelation: true`; validation walks aggregation, grouping, containment, nesting and voids/fills (a chain may mix them), the audit accepts an entity or applicability that any of them allows, and `writeIdsXml` writes such a facet back without a relation. An explicit relation behaves as before. An empty or unrecognised `relation` is not read as "any": the audit flags it (`E_IFC_PARTOF_RELATION`), and `writeIdsXml` now writes it back as read instead of replacing it with the normalised relation.

- [#7431](https://github.com/LTplus-AG/ifc-lite/pull/7431) [`885055e`](https://github.com/LTplus-AG/ifc-lite/commit/885055e09aebde8bf62a6c0cf98e9efb85b6980f) Thanks [@louistrue](https://github.com/louistrue)! - A partOf facet without a relation is now described and reported as "part of" (de "Teil von", fr "rattaché à"), not as "contained in". Since [#7401](https://github.com/LTplus-AG/ifc-lite/issues/7401) such a facet follows any partOf relation, so the containment wording was wrong.

- [#7412](https://github.com/LTplus-AG/ifc-lite/pull/7412) [`59b0c5c`](https://github.com/LTplus-AG/ifc-lite/commit/59b0c5c82c66878caed7dde3330f2e274bbf1811) Thanks [@louistrue](https://github.com/louistrue)! - A prohibited specification (`<applicability maxOccurs="0">`) now reports every element it applies to as failed, with a "prohibited" check carrying the reason, so the element results, the passed/failed counts and the specification status agree. Previously each such element came back as passed while the specification failed through cardinality alone ([#7403](https://github.com/LTplus-AG/ifc-lite/issues/7403)). The `failures.prohibited` message now fills both its placeholders, naming the facet and the value found.
  
  The entity facet now matches the class the STEP line declares. `IfcBeamStandardCase` and the seven other IFC4 `*StandardCase` classes, `IfcDistributionFlowElement` and `IfcDistributionControlElement` were seen as their parent class, so an `IFCBEAMSTANDARDCASE` facet matched nothing and an `IfcBeamStandardCase` satisfied an `IFCBEAM` requirement. Reported `entityType` values for these elements now name their declared class ([#7402](https://github.com/LTplus-AG/ifc-lite/issues/7402)).

- [#7438](https://github.com/LTplus-AG/ifc-lite/pull/7438) [`693f991`](https://github.com/LTplus-AG/ifc-lite/commit/693f99104df0e7237531f986e1a3c5b015fe49d9) Thanks [@louistrue](https://github.com/louistrue)! - IDS: compare measure-typed attributes (for example `IfcDoor.OverallHeight`) in SI, inherit predefined property sets (for example `IfcDoorLiningProperties`) from a type object's `HasPropertySets` onto its occurrences in SI, and leave an area or volume unconverted when its project declares an AREAUNIT or VOLUMEUNIT it cannot resolve, instead of deriving it from the length unit or taking another project's ([#7395](https://github.com/LTplus-AG/ifc-lite/issues/7395)).

- [#7422](https://github.com/LTplus-AG/ifc-lite/pull/7422) [`62f3961`](https://github.com/LTplus-AG/ifc-lite/commit/62f3961f6680361bf948a00748ce21b2dbef9cb6) Thanks [@louistrue](https://github.com/louistrue)! - IDS predefined types now follow IDS 1.0 strictly ([#7394](https://github.com/LTplus-AG/ifc-lite/issues/7394)).
  
  - Entity facet `predefinedType`: the `ObjectType` (or a type object's `ElementType`) stands in for the predefined type only when the applicable `PredefinedType` is `USERDEFINED`. An element whose `PredefinedType` is unset or `NOTDEFINED` no longer matches a custom value through its `ObjectType`. The applicable `PredefinedType` is the type object's when it defines one (anything but unset or `NOTDEFINED`), else the occurrence's, and the user-defined name is read from that same entity.
  - Attribute facet `name=PredefinedType`: reads the `PredefinedType` attribute as stored on the entity. It no longer resolves to the `ObjectType` or to the type object's value, so an unset `PredefinedType` is a missing attribute and a `USERDEFINED` one has the value `USERDEFINED`.
  
  Models that relied on the old fallback, with a custom value in `ObjectType` but no `PredefinedType` of `USERDEFINED`, may now fail requirements that used to pass. Set `PredefinedType` to `USERDEFINED` on those elements (or their type objects).
- Updated dependencies [[`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`ee2b091`](https://github.com/LTplus-AG/ifc-lite/commit/ee2b0918c7b82be6c36f49f70dee346e0fe85aad), [`eec7de9`](https://github.com/LTplus-AG/ifc-lite/commit/eec7de970a21a12ef4d09eaed382f45f7210772a), [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`7f55425`](https://github.com/LTplus-AG/ifc-lite/commit/7f554255ca96f812c9d65cf2507d46980fe604c6), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`07318f2`](https://github.com/LTplus-AG/ifc-lite/commit/07318f213ad9362528b694e60cf6c058d5adf722), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`be7fb60`](https://github.com/LTplus-AG/ifc-lite/commit/be7fb6006ce8be46436a69d6fa611d11043f03ed), [`2a08aeb`](https://github.com/LTplus-AG/ifc-lite/commit/2a08aeb4a1d903e565835d45f7d0bd359823f0a4), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`2499fdb`](https://github.com/LTplus-AG/ifc-lite/commit/2499fdb249eeffea22fa01c2f0fb12defe812e4a), [`fcad301`](https://github.com/LTplus-AG/ifc-lite/commit/fcad3010976b42d5de194d8018486c4d178d0ddf), [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af), [`cba05ef`](https://github.com/LTplus-AG/ifc-lite/commit/cba05ef735316ee8415610d520a76ea4873f2b3d), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9), [`99aabe5`](https://github.com/LTplus-AG/ifc-lite/commit/99aabe5204988f807b0447c7ffda05d1176b187a), [`295a243`](https://github.com/LTplus-AG/ifc-lite/commit/295a2439e533af87a838ee2f252d87da19755890), [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77)]:
  - @ifc-lite/parser@9.3.0
  - @ifc-lite/data@6.2.0

## 3.2.0

### Minor Changes

- [#6494](https://github.com/LTplus-AG/ifc-lite/pull/6494) [`4a9e7ad`](https://github.com/LTplus-AG/ifc-lite/commit/4a9e7ad337bafc495aa02be9e46a6ef130b9a075) Thanks [@louistrue](https://github.com/louistrue)! - IDS report block: fixed pass percentage and two layouts ([#6470](https://github.com/LTplus-AG/ifc-lite/issues/6470)). A pass rate was floored, so 70 of 7,972 entities passing read `0%` (and 9,999 of 10,000 would read `100%`), which said "nothing passes" when something did. `@ifc-lite/ids` now exports `boundedPassRate`, which keeps a partial result between 1% and 99%; the validator, rule engine, IDS panel, HTML export and document block all use it. The documentation page's IDS report block gets a Layout setting: Compact (one row per check and requirement, a coloured percent bar and only the attribute or property name) and Long (the full requirement text, wrapped rather than cut off, in both the preview and the PDF). Existing saved documents keep their current layout until you pick one; newly added blocks start Compact.

- [#6463](https://github.com/LTplus-AG/ifc-lite/pull/6463) [`64c343b`](https://github.com/LTplus-AG/ifc-lite/commit/64c343bfea7de91b2a44a895f6302f3b1a7f70a7) Thanks [@louistrue](https://github.com/louistrue)! - Carry an information-validation rule's `severity` on its validation result ([#6372](https://github.com/LTplus-AG/ifc-lite/issues/6372)). `SpecificationSummary` gains an optional `severity: 'error' | 'warning'` (absent means `'error'`; IDS never sets it), and `runRuleSet` fills it from each rule, so a report consumer can tell warning failures from failures without the rule file. `ifc-lite check` now reads the severity off the report for its `--fail-on` exit code, with unchanged results.

### Patch Changes

- [#6557](https://github.com/LTplus-AG/ifc-lite/pull/6557) [`2c6be4a`](https://github.com/LTplus-AG/ifc-lite/commit/2c6be4a52f513f174d8eae9bea4e77c7f00edea4) Thanks [@louistrue](https://github.com/louistrue)! - Bound IDS compound entity/name lookup caches to prevent Map exhaustion during large validations. Evicted lookups are recomputed without changing validation results. Preserve per-entity source parsing caches so repeated specifications continue to reuse parsed data.
  
  Validations exceeding the retained compound-lookup working set may recompute those lookups, trading additional CPU work for bounded cache retention.
- Updated dependencies [[`7780cb0`](https://github.com/LTplus-AG/ifc-lite/commit/7780cb05878c574ebd2a9f631ca6757233e845d3), [`e01487f`](https://github.com/LTplus-AG/ifc-lite/commit/e01487ff2f40fa758b73b3ec9a6abba9f9ff646b), [`ec983d3`](https://github.com/LTplus-AG/ifc-lite/commit/ec983d378bfccc2b65fb636a76e321a2c9482aa4)]:
  - @ifc-lite/parser@9.2.0

## 3.1.0

### Minor Changes

- [#6153](https://github.com/LTplus-AG/ifc-lite/pull/6153) [`333e3fe`](https://github.com/LTplus-AG/ifc-lite/commit/333e3fe665ab284c7bcd8219916156f3d57d16c5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Property facet checking now matches upstream ifctester (IfcOpenShell) in three cases ([#6117](https://github.com/LTplus-AG/ifc-lite/issues/6117)):
  
  - A string-typed value (`IfcLabel`/`IfcText`/`IfcIdentifier`, or a plain-string accessor value under a string-typed `dataType` facet) now compares as an exact string instead of falling back to numeric tolerance: a value of `IFCLABEL('1.0000001')` now correctly **fails** a requirement value of `1` (previously passed). This is decided by the value's EXPRESS base (`IfcDate`/`IfcDateTime`/`IfcDuration` are EXPRESS STRING and are now correctly exact-string too, even in an `<enumeration>` requirement, which had no cast-gate protection); an unrecognised `dataType` name also falls to exact-string rather than to coercion.
  - A property `baseName`/`propertySet` `<simpleValue>` with leading/trailing whitespace is kept verbatim instead of trimmed, so a property named `' Spaced'` is now found (previously reported "not found"). The same fix applies to a bare `<xs:restriction>` value with no `<pattern>`/`<enumeration>`/bounds child (e.g. `<xs:restriction base="xs:string"> Foo </xs:restriction>`).
  - A property whose value is empty (`''`), null/undefined, or the `IfcLogical` `UNKNOWN` state is now treated as absent under `optional` cardinality, so it **passes** (previously failed with "must have a value, got (empty)"). `prohibited` already passed; the default `required` cardinality still fails, unchanged.

### Patch Changes

- [#6069](https://github.com/LTplus-AG/ifc-lite/pull/6069) [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b) Thanks [@louistrue](https://github.com/louistrue)! - Preserve IFC material associations forwarded by the server, including their names, categories, and definition identities, so models parsed by the server can evaluate material values without mistaking partial legacy payloads for verified mismatches.

- [#6419](https://github.com/LTplus-AG/ifc-lite/pull/6419) [`71b74cf`](https://github.com/LTplus-AG/ifc-lite/commit/71b74cfdbe9f60a8df3ebb728b264dbac2416fd5) Thanks [@louistrue](https://github.com/louistrue)! - Document the IDS bridge's source-snapshot entity-index reads for the live-entity census.

- [#6054](https://github.com/LTplus-AG/ifc-lite/pull/6054) [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcPropertyReferenceValue` now reads as the `Name` of the object it references (a material, person, document, classification reference, …). If the object has no `Name`, it reads as its `Identification`, and failing that as `#<id>`. The parser used to take the `UsageName` slot for the reference, so every reference property read as empty. That was a bug, and rules and the property panel now see the referenced name. It also applies to references nested inside a complex property. IDS property checks on a reference property now compare against that name as well. The server's data model (`apps/server`) had the same slot bug and now reads references the same way, and so does the Rust mutation-log STEP writer's property base.
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`f8303f2`](https://github.com/LTplus-AG/ifc-lite/commit/f8303f2ef22706718b616a20b4c04d22c86d5e4d), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`64fc00a`](https://github.com/LTplus-AG/ifc-lite/commit/64fc00a700124a9a2ee73a778110704fe49ca36a), [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b), [`17bbdf2`](https://github.com/LTplus-AG/ifc-lite/commit/17bbdf29a624072119c22cc1a50538f9edef5ad5), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`eb09636`](https://github.com/LTplus-AG/ifc-lite/commit/eb096369e13edcbb933c989ab87372d5062e975b), [`9828849`](https://github.com/LTplus-AG/ifc-lite/commit/9828849515862f0649f31a6433a5870e77249709), [`36fcb46`](https://github.com/LTplus-AG/ifc-lite/commit/36fcb4614d66a4d2fc57ae0efdcb7c8edba4d3d1), [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/parser@9.1.0
  - @ifc-lite/encoding@2.3.0
  - @ifc-lite/regex-guard@0.3.0

## 3.0.3

### Patch Changes

- [#5589](https://github.com/LTplus-AG/ifc-lite/pull/5589) [`a2e5d2d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e5d2d9aa578efeb6d3becdc94335650b89f67d) Thanks [@louistrue](https://github.com/louistrue)! - IDS external-reference classifications ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)): an authored typed value (e.g. an `IfcIdentifier` whose text is `[#22](https://github.com/LTplus-AG/ifc-lite/issues/22)` or `$`) is read as its text instead of being re-parsed as a reference or unset token.
- Updated dependencies [[`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9)]:
  - @ifc-lite/data@6.0.0
  - @ifc-lite/parser@9.0.0
  - @ifc-lite/codegen@1.18.1

## 3.0.2

### Patch Changes

- Updated dependencies [[`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398)]:
  - @ifc-lite/data@5.3.0

## 3.0.1

### Patch Changes

- Updated dependencies [[`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0), [`579b759`](https://github.com/LTplus-AG/ifc-lite/commit/579b7590bfe79cad5689cc89ab8082f95b5d6ea3)]:
  - @ifc-lite/data@5.2.0
  - @ifc-lite/parser@8.2.0

## 3.0.0

### Major Changes

- [#5305](https://github.com/LTplus-AG/ifc-lite/pull/5305) [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking (`@ifc-lite/ids`):** `PropertyValueResult.dataType` and `PropertySetInfo` properties' `dataType` are now `string | undefined`, where `undefined` means the type is unknown. Code that assumed a `string` must handle `undefined`.
  
  An IDS property facet that requires a `dataType` now **fails** when the property's dataType is unknown, instead of skipping the check ([#5224](https://github.com/LTplus-AG/ifc-lite/issues/5224)). A spec that demanded `IFCBOOLEAN` used to pass `"not-a-boolean-at-all"` whenever the stored property carried no dataType.
  
  - `@ifc-lite/ids`: the new failure type `PROPERTY_DATATYPE_UNKNOWN` holds under every optionality, `prohibited` included, so "cannot verify" is never a pass. It has messages in both formatters and in en/de/fr. Only a property flagged `dataTypeMixed` (an `IfcPropertyTableValue`, whose columns differ in type by design) is exempt, and it defers to the value match, as upstream ifctester does. The property overlay resolver no longer manufactures `''` for a correction created without a dataType. `PropertySetInfo` properties now type `dataType` as `string | undefined` and gain `dataTypeMixed`. A predefined property set's attributes (`IfcDoorPanelProperties.PanelOperation`, …) take their declared EXPRESS type as their dataType.
  - `@ifc-lite/parser`: `IfcPropertyListValue` and `IfcPropertyEnumeratedValue` carry the one `dataType` their members share, and a table sets `dataTypeMixed`. The new export `getAttributeTypeForSchema` returns an attribute's declared EXPRESS type.
  - `@ifc-lite/data`: `Property` gains `dataTypeMixed`.
  - `@ifc-lite/server-client`: `Property` gains `data_type_mixed`, decoded from the server's new `data_type_mixed` column (data-model payload v7).

### Minor Changes

- [#5280](https://github.com/LTplus-AG/ifc-lite/pull/5280) [`51cb84d`](https://github.com/LTplus-AG/ifc-lite/commit/51cb84d29c5d6add21d94ffd9947f7c6884f5b39) Thanks [@louistrue](https://github.com/louistrue)! - Fix `xs:totalDigits`/`xs:fractionDigits` counting the wrong digits for a value in scientific notation ([#5186](https://github.com/LTplus-AG/ifc-lite/issues/5186)). A string such as `"1.5e3"` or `"1E3"` had its `e`/`E` and exponent digits counted as digits of the value. The digit counter now reads the exponent and applies it arithmetically to the lexical digits, so `"1.5e3"` counts as 1500 (4 total, 0 fraction). The count stays exact beyond double precision, and a huge exponent is never expanded into a string. Both the pass/fail check and the failure-reason text use the same counter. Validation outcomes can change for digit facets checked against exponential values, so this is `minor`.

- [#5246](https://github.com/LTplus-AG/ifc-lite/pull/5246) [`d6f65a0`](https://github.com/LTplus-AG/ifc-lite/commit/d6f65a009b72bef2f11c65e2b577b4d621abd0eb) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `passRate`/`overallPassRate` reporting 100 on a specification (or a
  whole report) that fails on cardinality (`minOccurs`/`maxOccurs`) with no
  individual entity failures — e.g. three matching entities under
  `maxOccurs: 2` each satisfy their own requirements, so the old
  `passedCount / totalEntities` formula landed on 100 while `status` was
  `'fail'`. `passRate` and `overallPassRate` are now clamped to 0 whenever
  the corresponding `status`/`failedSpecifications` says the check failed
  and the formula would otherwise disagree with it; a spec that fails on
  genuine per-entity requirement failures keeps its real (already `< 100`)
  rate. Bumped `minor` because the corrected numbers are consumer-visible —
  scripts, dashboards or agents reading `passRate` today may be silently
  trusting the old, misleading value.

- [#5276](https://github.com/LTplus-AG/ifc-lite/pull/5276) [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f) Thanks [@louistrue](https://github.com/louistrue)! - IDS validation of a live, edited model now validates the session's effective model instead of the file as parsed ([#5184](https://github.com/LTplus-AG/ifc-lite/issues/5184)). `createDataAccessor` takes an optional third `entityVisibility` argument (`EntityVisibilityView`). A `MutablePropertyView` satisfies it structurally, and so does a plain structured-clone snapshot. When it is supplied:
  
  - `getAllEntityIds()` and `getEntitiesByType()` enumerate through the shared `@ifc-lite/data` effective-entity accessor. A deleted entity is no longer counted, validated or reported. An entity created this session is validated under its class, and a retyped entity under its new class. `getEntitiesByType()` is the dominant path, because every specification whose applicability names an entity type resolves through it.
  - `getEntityType()` answers the same effective class. A created entity's authored attributes (Name, GlobalId, Description, …) are read from its creation payload, because it has no source bytes.
  
  Omitting the argument leaves the accessor answering for the parsed file, unchanged. Attribute and quantity edits are still not reflected. The MCP `ids_validate` tool now passes its model's mutation view.

- [#5298](https://github.com/LTplus-AG/ifc-lite/pull/5298) [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5) Thanks [@louistrue](https://github.com/louistrue)! - IDS material facets no longer report `MATERIAL_MISSING` for an element that has a material on a server-parsed model ([#5227](https://github.com/LTplus-AG/ifc-lite/issues/5227)). The contract follows the classification facet's `unresolved` handling ([#3948](https://github.com/LTplus-AG/ifc-lite/issues/3948)). A proven material association satisfies a presence-only material facet. A value-constrained facet that no readable material satisfies reports the new failure type `MATERIAL_UNRESOLVED`, which is neither `MATERIAL_MISSING` nor `MATERIAL_VALUE_MISMATCH`. That failure **fails** the requirement even when its optionality is `prohibited`, so "cannot verify" is never reported as a pass. `MaterialInfo` gains `unresolved`, and an unresolved entry carries `name: ''` (as `ClassificationInfo` does), so `name` stays a `string`. The failure has a user-facing message in both formatters and in the en/de/fr locales.

- [#5291](https://github.com/LTplus-AG/ifc-lite/pull/5291) [`7e8d225`](https://github.com/LTplus-AG/ifc-lite/commit/7e8d225273d3f20d727dac879e31ac4e6ce165bb) Thanks [@louistrue](https://github.com/louistrue)! - `ruleSetToIds` exports the rules of a rule set that IDS 1.0 can express as IDS XML. It never approximates: each rule without an exact IDS equivalent is refused with every reason listed. `@ifc-lite/ids` now exports `translateXsdRegex`, the XSD-to-JavaScript regex translator its checker uses.

- [#5286](https://github.com/LTplus-AG/ifc-lite/pull/5286) [`18650b0`](https://github.com/LTplus-AG/ifc-lite/commit/18650b0c67973833f675c6b8128ab55250a47efd) Thanks [@louistrue](https://github.com/louistrue)! - `xs:pattern` facets now evaluate XSD character-class subtraction (`[a-z-[aeiou]]`) exactly ([#5183](https://github.com/LTplus-AG/ifc-lite/issues/5183)). The matcher used to approximate the construct as its positive class, so `[a-z-[aeiou]]` became `[a-z]` and a consonants-only pattern accepted `"aeiou"`, which is exactly the value it was written to exclude. Subtraction is now translated to a negative lookahead, `(?:(?![aeiou])[a-z])`. That form matches the same single characters, nests (`[a-z-[b-y-[c]]]`), and translates XSD escapes on either side. A subtraction that cannot be delimited, such as an unterminated one, is refused, so its specification fails with an error that names the construct. The document auditor no longer warns `W_REGEX_UNVERIFIED` for a well-formed subtraction, because the runtime now evaluates it faithfully.
  
  This changes validation outcomes for IDS files that use subtraction patterns: values the pattern excludes now fail where they used to pass. Patterns without subtraction are unaffected.

### Patch Changes

- [#5337](https://github.com/LTplus-AG/ifc-lite/pull/5337) [`45ddd91`](https://github.com/LTplus-AG/ifc-lite/commit/45ddd91d1cee1c261ca5f1b1d0087fb2e070690f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a broken classification chain (a dangling `ReferencedSource`, an unreadable entity, an entity of an unexpected type, or a cycle) reporting a confident `CLASSIFICATION_SYSTEM_MISMATCH` instead of `CLASSIFICATION_UNRESOLVED`. `walkClassificationChain` (`@ifc-lite/parser`) and the structurally identical `IfcExternalReferenceRelationship` walk in `@ifc-lite/ids`'s `resolveClassifications` both stopped without reporting anything when the chain could not be followed to an `IfcClassification` root, leaving `system` `undefined` — indistinguishable from a chain that legitimately ends without naming one (`ReferencedSource` omitted, which is schema-legal). Both walks now mark the classification record `unresolved` when the chain genuinely could not be resolved, so the IDS classification facet reports `CLASSIFICATION_UNRESOLVED` (the same fail-closed path [#3948](https://github.com/LTplus-AG/ifc-lite/issues/3948) already established) instead of asserting a system mismatch the data never proved.

- [#5467](https://github.com/LTplus-AG/ifc-lite/pull/5467) [`4041f2f`](https://github.com/LTplus-AG/ifc-lite/commit/4041f2f75ae136a400e11de5c546bb136e97e8ef) Thanks [@louistrue](https://github.com/louistrue)! - IDS classification facets on a live, edited model read `IfcExternalReferenceRelationship` classifications of non-rooted resources (materials, profiles) from the session's effective model ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). A relationship deleted this session no longer classifies its material, and one created this session does. Created classification references in the chain are read from their authored payload. Pass the model's mutation view as `createDataAccessor`'s third argument, as before.

- [#5548](https://github.com/LTplus-AG/ifc-lite/pull/5548) [`a341dc9`](https://github.com/LTplus-AG/ifc-lite/commit/a341dc9512531a353c12d264b806a527d8de63f6) Thanks [@louistrue](https://github.com/louistrue)! - IDS external-reference classifications on a live model ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249) follow-up): the session's relationship list and record reader are built once per accessor instead of on every `getClassifications` call; an authored string attribute is read as the literal value (it was un-quoted, disagreeing with the STEP writer), and an authored typed value is unwrapped.
- Updated dependencies [[`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`45ddd91`](https://github.com/LTplus-AG/ifc-lite/commit/45ddd91d1cee1c261ca5f1b1d0087fb2e070690f), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`5665917`](https://github.com/LTplus-AG/ifc-lite/commit/566591746eead289fcc5aa60258ef96b30366456), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`6314cbe`](https://github.com/LTplus-AG/ifc-lite/commit/6314cbed245efb39552487307be55b6884fd0b97), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`4175a1e`](https://github.com/LTplus-AG/ifc-lite/commit/4175a1e0e8b055de2a5c58288a87b84c3c85c610)]:
  - @ifc-lite/data@5.1.0
  - @ifc-lite/parser@8.1.0

## 2.0.0

### Major Changes

- [#5149](https://github.com/LTplus-AG/ifc-lite/pull/5149) [`04ef10f`](https://github.com/LTplus-AG/ifc-lite/commit/04ef10fef50f8e53e96430741afc27a69ebff906) Thanks [@louistrue](https://github.com/louistrue)! - Generalise the validation report shape (issue [#5138](https://github.com/LTplus-AG/ifc-lite/issues/5138)) so a future rule-set
  ("information validation") engine can share it with IDS validation.
  
  **Breaking**: `IDSValidationReport.document` moved to `source.document`
  (`source: { kind: 'ids'; document: IDSDocument }`), and `modelInfo` is now
  an array (`ValidationModelInfo[]`) instead of a single object. JSON exports
  of a report now include `source`/`modelInfo` in the new shape.
  
  Added exports: `ValidationSource`, `SpecificationSummary`,
  `RequirementSummary`, `CheckKind`, `FailureReasonCode`, `SetResult`,
  `RequirementResult`, `EntityResult`, `SpecificationResult`,
  `ValidationReport`, `ValidationModelInfo`.
  
  `IDSSpecificationResult`, `IDSEntityResult`, `IDSRequirementResult` and
  `IDSModelInfo` are unchanged in spirit (kept as narrowings/aliases of the
  new general types) — existing IDS-only code keeps working once the report
  literals it builds carry `source`/`modelInfo[]` instead of
  `document`/`modelInfo`.

### Minor Changes

- [#5160](https://github.com/LTplus-AG/ifc-lite/pull/5160) [`bef4149`](https://github.com/LTplus-AG/ifc-lite/commit/bef41495ccdcf1dbc8e5024f633c74b44ccef137) Thanks [@louistrue](https://github.com/louistrue)! - Export `calculateSummary` from `packages/ids/src/validation/validator.ts`
  (issue [#5138](https://github.com/LTplus-AG/ifc-lite/issues/5138) PR 3). The viewer's rule engine is a second producer of
  `ValidationReport`/`IDSValidationSummary` over the same general
  `SpecificationResult[]` shape and needs the identical pass/fail-rollup
  algorithm — one exported function instead of two copies that could drift.
  Its parameter type widened from `IDSSpecificationResult[]` to
  `readonly SpecificationResult[]` (a proper supertype, per the existing
  `IDSSpecificationResult`-is-a-`SpecificationResult` narrowing), so every
  existing call site keeps compiling unchanged.

## 1.17.4

### Patch Changes

- Updated dependencies [[`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe), [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca), [`ec114fe`](https://github.com/LTplus-AG/ifc-lite/commit/ec114fefabfd1b3a23d6a25545610652db6c5342), [`19af4c9`](https://github.com/LTplus-AG/ifc-lite/commit/19af4c9b5529a9052daf8a023ebe4e5144b9db2f), [`6e283f0`](https://github.com/LTplus-AG/ifc-lite/commit/6e283f0fb187195aae76097dd4ee1660a20ae325), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c)]:
  - @ifc-lite/data@5.0.0
  - @ifc-lite/parser@8.0.0
  - @ifc-lite/codegen@1.18.0

## 1.17.3

### Patch Changes

- Updated dependencies [[`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`9f34896`](https://github.com/LTplus-AG/ifc-lite/commit/9f34896cc7c8e19ce9a75367aa8b4cfa23877944), [`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`ef42c0e`](https://github.com/LTplus-AG/ifc-lite/commit/ef42c0edeb4081e0ad9318c3a0f32301a30e6936), [`39153d1`](https://github.com/LTplus-AG/ifc-lite/commit/39153d155e8c0a5620cdc1802837d6e0f9e7619b), [`37a5949`](https://github.com/LTplus-AG/ifc-lite/commit/37a5949b1ed3786b52602b62d04bf1ac451844b3), [`84941dd`](https://github.com/LTplus-AG/ifc-lite/commit/84941dd8413a153040714968dcd684a610334c9a), [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940)]:
  - @ifc-lite/parser@7.1.0
  - @ifc-lite/data@4.5.0

## 1.17.2

### Patch Changes

- Updated dependencies [[`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053), [`20bff7c`](https://github.com/LTplus-AG/ifc-lite/commit/20bff7c4069d267aa2662266b6213c3b2b406753)]:
  - @ifc-lite/parser@7.0.0

## 1.17.1

### Patch Changes

- Updated dependencies [[`863a60e`](https://github.com/LTplus-AG/ifc-lite/commit/863a60ea70034cb8b5c2ebd27e7153a312556c6c)]:
  - @ifc-lite/parser@6.5.0

## 1.17.0

### Minor Changes

- [#4780](https://github.com/LTplus-AG/ifc-lite/pull/4780) [`d342909`](https://github.com/LTplus-AG/ifc-lite/commit/d3429093f06cb8f5405ac9792ec2aadbcf69f140) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The viewer's selector adapter's `material=` filter term now matches an element's material Category as well as its Name, mirroring IfcOpenShell's grammar: a wall whose `IfcMaterial` is Name "Fired Clay Brick" / Category "Masonry" now matches `material=Masonry`, where before only a Category-blind Name comparison ran and the term silently matched nothing. Category values are collected through `flattenMaterials`, the IDS material facet's own flattener (now exported from `@ifc-lite/ids`), reused rather than re-walked, so the selector's `material=` and the IDS `<material>` facet answer "does this element's material graph carry X" through one traversal instead of two that could drift. Material NAME matching (layer / constituent / profile / list members, `[#1462](https://github.com/LTplus-AG/ifc-lite/issues/1462)`) is unchanged and still excludes a layer's own label.

## 1.16.6

### Patch Changes

- Updated dependencies [[`bb42608`](https://github.com/LTplus-AG/ifc-lite/commit/bb426086f8a3e07d1035f2baa3be973c41cba3e0), [`a2bc270`](https://github.com/LTplus-AG/ifc-lite/commit/a2bc270fb652466f4bd30511aa560997637ee83b), [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c), [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf), [`2ecf0f0`](https://github.com/LTplus-AG/ifc-lite/commit/2ecf0f096d0f2d6079963040d3293e5964785486), [`4986957`](https://github.com/LTplus-AG/ifc-lite/commit/4986957c383b88616f3807ee5fe27d41fb0380f4)]:
  - @ifc-lite/parser@6.4.0
  - @ifc-lite/data@4.4.0

## 1.16.5

### Patch Changes

- Updated dependencies [[`3af8c93`](https://github.com/LTplus-AG/ifc-lite/commit/3af8c938050373cf95c09502573dead0fd425467)]:
  - @ifc-lite/data@4.3.0
  - @ifc-lite/parser@6.3.0

## 1.16.4

### Patch Changes

- Updated dependencies [[`e46e766`](https://github.com/LTplus-AG/ifc-lite/commit/e46e766640bd37553b1f92f53bb384a47f58e66a), [`1120b6a`](https://github.com/LTplus-AG/ifc-lite/commit/1120b6a3acbbbb579a4e454083b862ed1d445200)]:
  - @ifc-lite/parser@6.2.1
  - @ifc-lite/data@4.2.1

## 1.16.3

### Patch Changes

- Updated dependencies [[`74aa364`](https://github.com/LTplus-AG/ifc-lite/commit/74aa364a14360f2af67a1902d7760b623d95c029), [`53003de`](https://github.com/LTplus-AG/ifc-lite/commit/53003de1e36a956b7f51e9dffc035218477d5d3c)]:
  - @ifc-lite/parser@6.2.0

## 1.16.2

### Patch Changes

- Updated dependencies [[`3fdbc2b`](https://github.com/LTplus-AG/ifc-lite/commit/3fdbc2b599fad2b1c43ffe014d2bab5f8b8c576c), [`3a1a322`](https://github.com/LTplus-AG/ifc-lite/commit/3a1a3229412b7822438fa5dba653f6c4e1bd239f), [`7f80d53`](https://github.com/LTplus-AG/ifc-lite/commit/7f80d53d2a2c158a322ec541ce064365f3f3ca8a), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e), [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c), [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7), [`53c65fe`](https://github.com/LTplus-AG/ifc-lite/commit/53c65fecdac95b4c19a661be923c225d104a7be8), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e)]:
  - @ifc-lite/parser@6.1.0
  - @ifc-lite/data@4.2.0

## 1.16.1

### Patch Changes

- [#4211](https://github.com/LTplus-AG/ifc-lite/pull/4211) [`098e241`](https://github.com/LTplus-AG/ifc-lite/commit/098e2419cac5bd72f5524c7cddfa1b4da7971696) Thanks [@mpancera](https://github.com/mpancera)! - Expose the runtime hierarchy helpers as their own subpath,
  `@ifc-lite/codegen/schema-hierarchy`, and import them from there in the two
  runtime call sites (`lod0-generator`, the IDS classification bridge).
  
  The package root exports two things with different audiences: the generator,
  which imports `node:fs` and `node:path` because it reads `.exp` files and
  writes source, and the `isSubtypeOf` family, which is pure and is meant to be
  called at runtime against a generated `SCHEMA_REGISTRY`. Importing the second
  therefore dragged the first along. In a bundler that tree-shakes, the generator
  falls away and nothing is wrong. In a dev server that does not, it is fetched
  and evaluated, the `node:fs` stub throws at import, and the viewer never
  mounts — it cycles through boot-self-heal reloads on a blank page.
  
  `schema-hierarchy.ts` has no imports at all, so the subpath is browser-safe by
  construction rather than by convention, and the existing build already emits
  `dist/schema-hierarchy.js` and its declarations. The root entry keeps every
  export it had, so nothing that imports it today has to change.

- [#4290](https://github.com/LTplus-AG/ifc-lite/pull/4290) [`ed2a067`](https://github.com/LTplus-AG/ifc-lite/commit/ed2a067ca713b14cf0d9b658789d22f4c78c7731) Thanks [@BIMvoice](https://github.com/BIMvoice)! - An IDS bounds restriction (`xs:minInclusive`/`maxInclusive`/`minExclusive`/`maxExclusive`/`totalDigits`/`fractionDigits`) whose `@value` couldn't be parsed — a value with no parseable leading number (e.g. `"not-a-number"`), or a negative digit-count facet — used to be silently dropped and treated as absent, so the restriction fell back to unbounded and matched every value instead of rejecting the ones it was meant to reject. `parseRestriction` now records which facet failed to parse, `matchBounds` fails closed (rejects every value) whenever that happened instead of silently passing everything, and the failure reason and the `xs:restriction` coherence audit both call out the malformed facet by name so the cause is visible rather than looking like an ordinary value mismatch. A legitimately absent facet, and a well-formed restriction, are unaffected.
  
  The clear "malformed and cannot be evaluated" explanation initially only reached `getConstraintMismatchReason`, a function the real validation report never calls — every actual `validateIDS` failure for a malformed restriction instead read the self-contradictory "does not match expected any value" (via `formatConstraint`/`formatBounds` falling through to its default). `formatBounds` now renders the same broken-facet explanation whenever `unparseableFacets` is set, so `failureReason` and `expectedValue` in the actual validation report both name the offending facet and its raw value instead of claiming "any value". A well-formed restriction's message is unchanged.

- [#4349](https://github.com/LTplus-AG/ifc-lite/pull/4349) [`aa73bb7`](https://github.com/LTplus-AG/ifc-lite/commit/aa73bb777ada7cec655621496401e4f8cf693a2f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `resolveEffectivePropertySets` (the IDS bridge's write overlay, used when an in-session IDS correction is applied) used to look up a property's property set with `result.find(p => p.name === psetName)`, stopping at the first same-named set. An entity carrying two distinct `IfcPropertySet`s sharing a name (e.g. one via the type, one via the occurrence) could have a correction silently land on the wrong set — a value update pushed a duplicate property onto the wrong set while the real one stayed stale, and a delete against the wrong set left the real property fully intact with no error. Every same-named set is now scanned: an update lands on whichever same-named set actually carries the property, a delete removes it from every same-named set that carries it, and a brand-new property (no same-named set has it yet) is created on the first same-named set, matching this function's pre-existing single-pset behaviour.

- [#4335](https://github.com/LTplus-AG/ifc-lite/pull/4335) [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Guard every place a caller-supplied regex pattern is compiled and run against untrusted input, closing a ReDoS (catastrophic-backtracking) hole: an IDS document's `xs:pattern` facet (four sites — the constraint matcher, the entity-type resolver, and two schema-audit sites in `@ifc-lite/ids`) and the viewer's bulk-edit "Name Pattern (Regex)" field (`@ifc-lite/mutations`'s `BulkQueryEngine.select`).
  
  New `@ifc-lite/regex-guard` package: a single shared guard (`assertGuardedRegexPattern`, `compileGuardedRegex`, `hasCatastrophicBacktrackingShape`) rejects a pattern over 256 characters or shaped like a known catastrophic-backtracking construct (`(a+)+`, `(.*)*`, …) before it is ever compiled. `@ifc-lite/extensions`'s bundle-test runner, which already had its own copy of this exact check, now imports the shared implementation instead of carrying a second one.
  
  A rejected pattern surfaces as a visible failure, not a silent non-match: an IDS specification whose pattern is rejected reports `status: 'fail'` with an `error` message (new optional field on `IDSSpecificationResult`) instead of reading as passing or not-applicable; the schema audit reports a new `E_REGEX_UNSAFE` issue; `BulkQueryEngine.select` and the entity-type resolver throw `UnsafeRegexPatternError`.
  
  This is a heuristic, not a complete defence — see the package's doc comment for what it does not catch.
- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`de30321`](https://github.com/LTplus-AG/ifc-lite/commit/de303215ad631d54069067682f443ef33d7d37f3), [`b5cb19a`](https://github.com/LTplus-AG/ifc-lite/commit/b5cb19ae80610107f7b3b3914efa7234dfbe4999), [`098e241`](https://github.com/LTplus-AG/ifc-lite/commit/098e2419cac5bd72f5524c7cddfa1b4da7971696), [`e69c9b5`](https://github.com/LTplus-AG/ifc-lite/commit/e69c9b5ac993e672ebd1e736c2b7d3997a7ac8bc), [`12e69fe`](https://github.com/LTplus-AG/ifc-lite/commit/12e69feb363ea31fb2c3513436366b01c54251e9), [`83fb539`](https://github.com/LTplus-AG/ifc-lite/commit/83fb539395e3638eb4c72a5c0fb2c508a8746adb), [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65), [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366), [`6f0078b`](https://github.com/LTplus-AG/ifc-lite/commit/6f0078bc8ae697c9e6f91ae5b36546476b0fee5b), [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724), [`78905e6`](https://github.com/LTplus-AG/ifc-lite/commit/78905e6866c33d97f6ee7e39e35c3f86d9121ae2), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`6110c0d`](https://github.com/LTplus-AG/ifc-lite/commit/6110c0d6bb0c1a96c4da4c056389ebc4dfe26631), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/parser@6.0.0
  - @ifc-lite/regex-guard@0.2.0
  - @ifc-lite/codegen@1.17.0

## 1.16.0

### Minor Changes

- [#3996](https://github.com/LTplus-AG/ifc-lite/pull/3996) [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The full IDS validator preserves `CLASSIFICATION_UNRESOLVED` as a nonpassing outcome for required, optional, and prohibited requirements. In particular, unknown classification presence cannot certify that a prohibition is satisfied.
  
  Fix a server-parsed (source-empty) store silently reporting a classification reached via `IfcExternalReferenceRelationship` (the mechanism non-rooted resources — `IfcMaterial`, `IfcProfileDef` — use instead of `IfcRelAssociatesClassification`) as `CLASSIFICATION_MISSING` ([#3954](https://github.com/LTplus-AG/ifc-lite/issues/3954)). `appendExternalReferenceClassifications` (`packages/ids/src/bridge/classifications.ts`) used to bail unconditionally whenever `store.source` was empty, so a genuinely classified material and an unclassified one were byte-identical to the IDS classification facet.
  
  Unlike the sibling `IfcRelAssociatesClassification` pathway ([#3948](https://github.com/LTplus-AG/ifc-lite/issues/3948)/[#3951](https://github.com/LTplus-AG/ifc-lite/issues/3951)), there is no relationship-graph fallback for this one: the server pipeline's `IfcTypeEnum` (`packages/data/src/types.ts`) has no slot for `IfcExternalReferenceRelationship`, `IfcMaterial` or `IfcProfileDef`, and the server resolves classifications only via `IfcRelAssociatesClassification`. So presence can be neither proven nor disproven for this pathway on a server-parsed store — the honest answer is `CLASSIFICATION_UNRESOLVED`, not a fabricated pass or a fabricated `CLASSIFICATION_MISSING`.
  
  `ClassificationInfo` gains a `presenceUnknown` flag (paired with `unresolved: true`), scoped to entities the IFC schema actually allows to be classified this way (`IfcMaterial`-family and `IfcProfileDef`-family types — an `IfcRoot` subtype like `IfcWall` can never be a `RelatedResourceObjects` target, so its genuinely-unclassified result is untouched). `checkClassificationFacet` (`packages/ids/src/facets/classification-facet.ts`) treats a `presenceUnknown` entry as not proving presence, so a presence-only facet reports `CLASSIFICATION_UNRESOLVED` instead of fabricating a `passed: true`. The `CLASSIFICATION_UNRESOLVED` message formatters (`translation/service.ts`, `validation/validator.ts`, and the `en`/`de`/`fr` locales) gain a distinct "presence cannot be determined" wording so this case never overclaims that the entity IS classified — the existing "classified, but unreadable" wording from [#3951](https://github.com/LTplus-AG/ifc-lite/issues/3951) is unchanged for its own (proven-present) case. The source-bearing (WASM) path is untouched.

- [#3943](https://github.com/LTplus-AG/ifc-lite/pull/3943) [`86c8c47`](https://github.com/LTplus-AG/ifc-lite/commit/86c8c477d96845b6564562b4209bc96b1dac878b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `@ifc-lite/ids/bridge` now exports the unit-scale resolver pair the IDS
  property-correction write path needs: `resolveEntityMeasureScales`,
  `toRaw`, and the `EntityMeasureScales` type they exchange.
  
  `resolveEffectivePropertySets` already forward-scales an override's raw
  value into base SI on read. A caller that WRITES a correction has to make
  the same trip in reverse, and doing that from its own copy of the scale
  lookup is how the two sides drift apart. Exporting the resolver and its
  inverse keeps one scale source for both directions.
  
  `toBaseSI` stays internal: the read side lives in this package, so nothing
  outside it consumes that half.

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

### Patch Changes

- [#3996](https://github.com/LTplus-AG/ifc-lite/pull/3996) [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `isNonRootedClassifiableResource` (`packages/ids/src/bridge/classifications.ts`) treating `IfcRelAssociatesProfileDef` (an IFC4X3 entity) as a possible `RelatedResourceObjects` target of an `IfcExternalReferenceRelationship`, because its name contains "PROFILEDEF". It is `SUBTYPE OF (IfcRelAssociates)` — a rooted relationship that POINTS AT a profile def via its own `RelatingProfileDef` attribute, not an `IfcProfileDef` itself — so a genuinely unclassified one was reported `CLASSIFICATION_UNRESOLVED` (presence cannot be determined) instead of the correct `CLASSIFICATION_MISSING`, on a server-parsed (source-empty) store. Excluded any type name starting with `IFCREL`, which every genuine `IfcProfileDef` descendant's name never does.

- [#3996](https://github.com/LTplus-AG/ifc-lite/pull/3996) [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `isNonRootedClassifiableResource` (`packages/ids/src/bridge/classifications.ts`) decided whether an entity type could be a `RelatedResourceObjects` target of an `IfcExternalReferenceRelationship` — used to determine when a server-parsed (source-empty) store should report `CLASSIFICATION_UNRESOLVED` rather than `CLASSIFICATION_MISSING`. Its `IfcProfileDef` half was a substring test (`includes('PROFILEDEF')` excluding an `IFCREL` prefix), the third string-matching predicate in this spot in three days, each wrong at a different edge (`startsWith('IFCMATERIAL')` over-matched; `endsWith('PROFILEDEF')` missed `IfcArbitraryProfileDefWithVoids`; `includes('PROFILEDEF')` over-matched `IfcRelAssociatesProfileDef`, patched ad hoc).
  
  Replaced the substring test with an explicit `PROFILE_DEF_TYPES` set (mirroring the existing `MATERIAL_DEFINITION_TYPES`), derived by walking every `SUBTYPE OF` chain in both `packages/codegen/schemas/IFC4_ADD2_TC1.exp` and `IFC4X3.exp` down to `IfcProfileDef`. Added `is-non-rooted-classifiable-resource.exp-derived.test.ts`, which re-derives the same answer directly from both `.exp` files at test time and asserts it against the code's answer for every entity name in both schemas, plus the exact entities each of the three historical bugs got wrong — so a future schema addition or a hand-edit to either set is checked against the schema itself, not just against today's fixtures.
  
  No behavior change for any entity type recognized before this patch; extends coverage to `IfcOpenCrossProfileDef` (IFC4X3-only).

- [#4041](https://github.com/LTplus-AG/ifc-lite/pull/4041) [`faf2946`](https://github.com/LTplus-AG/ifc-lite/commit/faf294674d88050501c3f0737cae555555b9ea5b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Export `@ifc-lite/codegen`'s generated schema hierarchy so type-membership questions ("is this entity a subtype of X?") can be answered from the actual EXPRESS `SUBTYPE OF` chain instead of a string test on the type name.
  
  `@ifc-lite/codegen` now ships its generated `ifc4` and `ifc4x3` bundles (`SCHEMA_REGISTRY`, entity/type/enum/select interfaces, serializers) as `@ifc-lite/codegen/ifc4` and `@ifc-lite/codegen/ifc4x3` subpath exports, and adds `isSubtypeOf` / `isSubtypeOfAny` / `isProperSubtypeOf` / `isProperSubtypeOfAny` helpers built on each bundle's `inheritanceChain`.
  
  `@ifc-lite/ids`'s `isNonRootedClassifiableResourceType` (deciding whether an entity can carry classifications via `IfcExternalReferenceRelationship`) and `@ifc-lite/export`'s LOD0 generator (excluding materials from candidate elements) now use these helpers instead of pinned `startsWith`/`endsWith`/`includes` string tests on the type name — the pattern behind three separate one-string-test-wrong-at-a-different-edge incidents in as many days.
- Updated dependencies [[`a24b8cf`](https://github.com/LTplus-AG/ifc-lite/commit/a24b8cff9598e48c75c5f9fbebd036e72c09063e), [`90f4859`](https://github.com/LTplus-AG/ifc-lite/commit/90f4859b73f694114baec821721be498757b9c48), [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b), [`68c322f`](https://github.com/LTplus-AG/ifc-lite/commit/68c322f91195adcf5b206d020025e11824b80d08), [`2ac2d03`](https://github.com/LTplus-AG/ifc-lite/commit/2ac2d03b874bd9f58637c8c8d194b8f8a9e563af), [`faf2946`](https://github.com/LTplus-AG/ifc-lite/commit/faf294674d88050501c3f0737cae555555b9ea5b), [`5cbe8aa`](https://github.com/LTplus-AG/ifc-lite/commit/5cbe8aac32ee1b8871357c7dcd9c1154161322d5)]:
  - @ifc-lite/parser@5.2.0
  - @ifc-lite/codegen@1.16.0

## 1.15.54

### Patch Changes

- [#3951](https://github.com/LTplus-AG/ifc-lite/pull/3951) [`af067e5`](https://github.com/LTplus-AG/ifc-lite/commit/af067e598e64cbc8265fdcd462ac9cb9727711a2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a server-parsed (source-empty) store reporting a genuinely classified entity as unclassified ([#3948](https://github.com/LTplus-AG/ifc-lite/issues/3948)). `extractClassificationsOnDemand` and `extractClassificationSystemsOnDemand` (`packages/parser/src/classification-resolver.ts`) resolved classification ids via the relationship graph on server-parsed stores, then unconditionally discarded the result with `if (!store.source?.length) return [];` — a classified entity was byte-identical to an unclassified one to every caller, including the IDS bridge.
  
  The classification's own attributes (system name, identification code, reference chain) genuinely cannot be read without raw STEP bytes, and no equivalent precomputed table exists for them on a server-parsed store (unlike type-inherited property sets, fixed for the same shape of bug in [#1795](https://github.com/LTplus-AG/ifc-lite/issues/1795)/[#1787](https://github.com/LTplus-AG/ifc-lite/issues/1787)). So both functions now signal "classified, but unresolved" distinctly from "genuinely unclassified": `extractClassificationsOnDemand` returns one `{ unresolved: true }` entry per resolved id instead of `[]`, and `extractClassificationSystemsOnDemand`'s return type changes from `string[]` to `{ names: string[]; unresolved: boolean }` (a breaking signature change with no known external callers today).
  
  The IDS classification facet checker (`packages/ids/src/facets/classification-facet.ts`) now treats presence-only facets correctly (a classified entity passes an "any classification" requirement instead of a false `CLASSIFICATION_MISSING`), and reports a new `CLASSIFICATION_UNRESOLVED` failure — distinct from `CLASSIFICATION_MISSING`/`CLASSIFICATION_VALUE_MISMATCH`/`CLASSIFICATION_SYSTEM_MISMATCH` — when a system/value-constrained facet cannot be verified because the matching classification's attributes are unreadable, instead of silently passing or failing on data it never read.
  
  Both message formatters (`packages/ids/src/translation/service.ts` and `packages/ids/src/validation/validator.ts`) now have a case for `CLASSIFICATION_UNRESOLVED` — previously both fell through to their `default` branch and showed the raw enum ("Validation failed: CLASSIFICATION_UNRESOLVED") in the viewer's IDS panel and exported reports, indistinguishable from a genuine violation. The message now states plainly that the entity is classified but the details could not be read from this data source. `ClassificationCard.tsx` (properties panel) gets the same "unavailable on this data source" treatment already added to `ModelMetadataPanel.tsx`, instead of rendering an empty "Classification / Unknown" card for an unresolved entry.
- Updated dependencies [[`af067e5`](https://github.com/LTplus-AG/ifc-lite/commit/af067e598e64cbc8265fdcd462ac9cb9727711a2), [`e1d807c`](https://github.com/LTplus-AG/ifc-lite/commit/e1d807cf4bf4f3bf25122fed4d7e3fde8296bf6d), [`6094e2f`](https://github.com/LTplus-AG/ifc-lite/commit/6094e2f16f27c80bc227f73bbdf634a770f17abc)]:
  - @ifc-lite/parser@5.1.0

## 1.15.53

### Patch Changes

- [#3459](https://github.com/LTplus-AG/ifc-lite/pull/3459) [`5dbc51d`](https://github.com/LTplus-AG/ifc-lite/commit/5dbc51d053b3a5d7ffa833374215c336c60548cc) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix IDS `<property>` requirements against `IFCAREAMEASURE`/`IFCVOLUMEMEASURE` values (both `Pset_*` and `Qto_*`) comparing the raw author-unit value instead of the base-SI value the IDS literal is always expressed in.
  
  `applyUnitConversion` gated unit conversion on `IFCLENGTHMEASURE`/`IFCPOSITIVELENGTHMEASURE` alone, so an area or volume measure was compared raw — the same defect [#3458](https://github.com/LTplus-AG/ifc-lite/issues/3458) fixes for length, one measure over. Area now converts by the SQUARE of the project's length scale and volume by the CUBE (not the length scale itself), preferring the file's explicitly declared `AREAUNIT`/`VOLUMEUNIT` (via `@ifc-lite/parser`'s `ProjectUnits` resolver) and falling back to `lengthScale ** 2` / `lengthScale ** 3` only when no such unit is declared. `IFCCOUNTMEASURE`, `IFCMASSMEASURE` and `IFCTIMEMEASURE` remain unconverted.

- [#3619](https://github.com/LTplus-AG/ifc-lite/pull/3619) [`abae27b`](https://github.com/LTplus-AG/ifc-lite/commit/abae27b5a08c3c5c8a706d144f3f5a08de096d93) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix an IDS `<attribute><name>ObjectType</name></attribute>` requirement reading the wrong IFC attribute when the entity's `PredefinedType` is a concrete, non-`USERDEFINED`, non-`NOTDEFINED` enum token.
  
  `checkAttributeFacet`'s `ObjectType` lookup went through `accessor.getObjectType`, the helper `matchPredefinedType` uses to resolve the USERDEFINED-name fallback (its own doc: "entity object type (predefined type)"). For an entity like `IfcWall` with `PredefinedType = STANDARD` and its own, unrelated `ObjectType = 'Steel I-Beam 200x100'`, that helper short-circuits on the `PredefinedType` enum and never looks at the entity's actual `ObjectType` attribute — so a required-and-present `ObjectType` value requirement was checked against `'STANDARD'` instead, and failed. The bridge's generic `getAttribute('ObjectType', …)` had the same conflation.
  
  `ObjectType` now routes through the plain attribute path (the same one `Tag`, `LongName`, and every other named attribute uses), which reads the entity's real attribute value; `PredefinedType` requirement checks are unaffected. Same root cause as [#2316](https://github.com/LTplus-AG/ifc-lite/issues/2316) (`getAncestors` sourcing a partOf parent's predefined-type match from `getObjectType` instead of the raw enum), here on the plain attribute-facet path instead of `partOf`.

- [#3555](https://github.com/LTplus-AG/ifc-lite/pull/3555) [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix IDS `<property>`/`<quantity>` requirements evaluating a length/area/volume value against the wrong project's declared unit scale on a file with more than one `IFCPROJECT`.
  
  A multi-`IFCPROJECT` file is not malformed — `MergedExporter`'s documented `auto` unit-reconciliation mode (issue [#1332](https://github.com/LTplus-AG/ifc-lite/issues/1332)) legitimately produces one when federating models that declare different length units, keeping each source model's own `IFCPROJECT`/`IFCUNITASSIGNMENT` rather than rescaling raw values. `collectAllPropertySets` (`packages/ids/src/bridge/properties.ts`) read a single `store.lengthUnitScale` — resolved once, from the file's FIRST `IFCPROJECT` — for every entity regardless of which project it actually belonged to. An entity belonging to a LATER project with a DIFFERENT declared unit was scaled by the wrong factor: quietly wrong, not absent, and compliance-critical for IDS (a `Width >= 100mm` requirement evaluates against the wrongly-scaled value and can flip pass to fail, or the reverse, with no signal to the author).
  
  `collectAllPropertySets` now resolves scales per entity via the new `resolveEntityMeasureScales` (`@ifc-lite/ids/bridge/units.ts`), which walks the entity's real spatial containment (`IfcRelContainedInSpatialStructure`/`IfcRelAggregates`, with an `IfcRelDefinesByType` hop for a type-level entity) up to its own owning `IfcProject` via the new `@ifc-lite/parser` export `resolveOwningIfcProjectId`, falling back to the store-wide default when the walk can't place the entity. An ordinary single-`IFCPROJECT` file (the overwhelming common case) takes an unchanged fast path with zero behaviour change.

- [#3578](https://github.com/LTplus-AG/ifc-lite/pull/3578) [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc) Thanks [@louistrue](https://github.com/louistrue)! - Fix an IDS length comparison silently rescaling by 1000x when the entity's own `IFCPROJECT` declares no length unit in a multi-`IFCPROJECT` (federated-merge) file.
  
  `resolveEntityMeasureScales` resolved the owning project and then took `extractLengthUnitScale` for it unconditionally. That call answers `1.0` both for "this project declares metres" and "this project declares no `LENGTHUNIT` at all" - `UnitsInContext` is OPTIONAL on `IfcContext`, so a federated model can legitimately arrive with none, and absence read as success. A 300 mm value owned by such a project was reported as 300 m, and its area/volume were derived from that same wrong length scale squared/cubed. Only a *declared* length unit now overrides the store-wide scale; an undeclared one takes the file-wide length, area and volume answer together, the same safe-miss direction the walk-failed fallback already takes.

- [#3670](https://github.com/LTplus-AG/ifc-lite/pull/3670) [`15d6d96`](https://github.com/LTplus-AG/ifc-lite/commit/15d6d96adbc4b36a3f787c2d111aaa199403193e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `auditIDSDocument` silently accepting `cardinality="optional"` on a `<partOf>` requirement. `ids.xsd` 1.0 types `<partOf>`'s `@cardinality` as `ids:simpleCardinality` (`{required, prohibited}`), unlike every other requirement facet's three-value `ids:conditionalCardinality`, so `optional` never tripped the coherence audit's generic "not a valid value" check — it is one of the three canonical tokens, just not one this facet accepts. A hand-authored IDS document using it now gets an `E_CARDINALITY_INVALID` finding from `auditIDSDocument`, matching what buildingSMART's own schema rejects.

- [#3458](https://github.com/LTplus-AG/ifc-lite/pull/3458) [`32104cb`](https://github.com/LTplus-AG/ifc-lite/commit/32104cbb5c59ea7af0b7b69d27fce15d17627723) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix IDS `<property>` requirements against `IfcElementQuantity` (`Qto_*`) length quantities comparing the raw author-unit value instead of the base-SI value the IDS literal is always expressed in.
  
  `collectAllPropertySets` already converted `IfcPropertySet` (`Pset_*`) length-typed values through `projectProperty`/`applyUnitConversion` before handing them to the validator, but `appendQuantitySets` built its quantity values directly from the raw parser record and skipped that step. On a millimetre-authored model, an `IfcQuantityLength` stored as `2000` (2 metres) compared against an IDS literal of `2` — which per the spec is always base SI — and the requirement false-failed even though the model complies. `appendQuantitySets` now routes every quantity through `projectProperty` with the project's `lengthUnitScale`, matching the property path.

- [#3601](https://github.com/LTplus-AG/ifc-lite/pull/3601) [`f7a17ca`](https://github.com/LTplus-AG/ifc-lite/commit/f7a17ca6bedff238ac22315278657801ac41ede0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix an `xs:restriction` carrying only `totalDigits` and/or `fractionDigits` silently rejecting every value it was checked against.
  
  `xs:totalDigits` and `xs:fractionDigits` are legal XSD facets (the IDS XSD's `<xs:restriction>` element re-uses the real XMLSchema type, which is why `packages/ids/src/audit/structural` already lists them as accepted facets) but the parser never recognised them as bounds facets. A restriction with only one of these two facets — no `pattern`/`enumeration`/min-max/length sibling — fell through `parseRestrictionFamilies`'s "no recognised facet" branch to an empty `enumeration` constraint, which `matchEnumeration` fails unconditionally: a spec-conforming value (e.g. `0.25` against `fractionDigits="2"`) was reported non-compliant on 100% of inputs, not just the genuinely out-of-range ones.
  
  `IDSBoundsConstraint` now carries `totalDigits`/`fractionDigits`, the parser reads them, and `matchBounds` evaluates them per XSD §4.3.11/§4.3.12 (value = i × 10⁻ⁿ): `fractionDigits` is `n`, the count of digits after the decimal point — leading fraction zeros DO count here since they fix the magnitude (`0.0025` → 4). `totalDigits` is the digit count of `i` — leading zeros, in the integer part AND in the fraction before the first non-zero digit, are absorbed into the `10⁻ⁿ` scale factor and do NOT count (`0.0025` → 2, not 4); trailing fraction zeros are dropped from both. `getConstraintMismatchReason`/`formatConstraint` report which facet rejected the value.

- [#3743](https://github.com/LTplus-AG/ifc-lite/pull/3743) [`233da61`](https://github.com/LTplus-AG/ifc-lite/commit/233da6172abd3f79cbcde6e827e503fe8eb3ac3e) Thanks [@louistrue](https://github.com/louistrue)! - `xs:date` / `xs:dateTime` / `xs:time` values are now checked against the calendar, not just the digit-run shape.
  
  Both places that decided whether an IDS literal is a valid date did it with a regex over digit runs — `^\d{4}-\d{2}-\d{2}(Z|[+-]\d{2}:\d{2})?$` and its dateTime/time siblings. A regex of that shape cannot express a calendar, so `2024-13-45` (month 13, day 45), `2023-02-29` (not a leap year), `2024-01-01+99:99` (timezone offset out of range) and `2024-01-01T99:99:99` all passed as valid. XML Schema Part 2 §3.2.7-3.2.9 puts a value space on top of the lexical shape and excludes every one of them, so an IDS restriction or attribute value carrying a non-conformant date passed a check whose whole job is to flag it.
  
  The calendar now lives in one place, `constraints/xsd-datetime.ts`, and both call sites go through it: the coherence audit's `xs:restriction @base` check (`E_RESTRICTION_VALUE_MISMATCH`) and the attribute/property facets' strict-cast gate (`literalCastsUnder`). Both dispatch on the shared `isXsdDateTimeBase` rather than listing bases themselves, which closes a second hole: the cast gate had arms for `xs:date` and `xs:dateTime` and none for `xs:time`, so a literal checked against a slot declaring `["xs:dateTime","xs:time"]` — `IfcTimeSeries.StartTime`, `IfcTimePeriod.EndTime`, `IfcWorkSchedule.StartTime` and their siblings — always found the permissive default through `xs:time` and passed whatever it was. An IDS attribute facet on those slots now gates its literal instead of waving it through. Month must be 1-12, the day must fall inside that month under the Gregorian leap rule, hour/minute/second must be in range with `24:00:00` accepted as XSD's end-of-day form and nothing else at hour 24, second 60 is rejected (XSD has no leap seconds), and a timezone offset must be within ±14:00 inclusive. Accepted lexical shapes are otherwise unchanged — a four-digit unsigned year, so the XSD spellings for years before 1 CE and after 9999 stay rejected exactly as they were.
  
  Parity with upstream `IDS-Audit-tool` remains the contract for the numeric arms, where upstream's generated pattern is the only statement of what it accepts. It is not a reason to accept a value XSD excludes: this is the same call already made for the digitless doubles the upstream pattern happens to match.
  
  `xs:duration` is untouched. Its regex has holes of its own (bare `P`), but they are a lexical question about designators rather than this calendar one, and the two copies of it disagree on fractional seconds; that needs its own decision.
  
  **One behaviour change worth stating plainly, because it can newly fail a document that used to pass.** Slots declaring `["xs:dateTime","xs:time"]` — `StartTime` / `EndTime` on the seven time-series and work-control entities — previously accepted *every* literal, because `literalCastsUnderAnyType` found `xs:time`'s permissive default and stopped. They are now gated, so an attribute facet carrying a non-XSD spelling (`2024-01-01T08:00`, `2024-01-01T08:00:00+01`, `2024-01-01 08:00:00`) reports `ATTRIBUTE_VALUE_MISMATCH` even when the IFC string matches byte for byte. All of those are genuinely outside the XSD lexical space and `xs:date`-only slots already behaved this way, so this is the gate starting to work rather than a new restriction. Measured exposure: 0 of the 389 corpus and fixture IDS files carry an attribute facet on such a slot.
  
  Verified by differential against libxml2 (the XSD 1.0 oracle) over 11,261 generated values: 6,314 values the old regexes accepted and this rejects, and libxml2 rejects every one of them; 0 values newly accepted. So the narrowing is entirely calendar, with no lexical narrowing riding along.

- [#3670](https://github.com/LTplus-AG/ifc-lite/pull/3670) [`15d6d96`](https://github.com/LTplus-AG/ifc-lite/commit/15d6d96adbc4b36a3f787c2d111aaa199403193e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `auditIDSDocument` reported five categories of document as clean that buildingSMART's `ids.xsd` 1.0 actually rejects — a wrong "valid" verdict for each. It now flags: `<specifications>` with no `<specification>` children (`ids:specificationsType` requires `minOccurs="1"`), a `<classification>` requirement missing `<system>` (`ids:classificationType` requires it, `minOccurs="1"`), `dataType` in mixed or lower case (`ids:upperCaseName` restricts to `[A-Z]+`; the IFC-schema lookup that identifies the intended type still matches case-insensitively on purpose, this is the separate check of whether the literal attribute is well-formed), `info/author` that is not an e-mail address, and `info/date` that does not lex as `xs:date`.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

- [#3355](https://github.com/LTplus-AG/ifc-lite/pull/3355) [`2b87396`](https://github.com/LTplus-AG/ifc-lite/commit/2b87396553df0f3c11a930e3dae8b8600d70a23f) Thanks [@louistrue](https://github.com/louistrue)! - The coherence audit and the strict cast now decide `xs:double` identically.
  
  `isValidLexicalForXsType` vetoed any value containing no digit before its regex
  ran, so it rejected `NaN`, `+INF` and `-INF` even though the regex one line above
  accepts them. The same veto tested the WHOLE lexeme, so `e5` passed on the
  strength of the exponent's digit while `literalCastsUnder` rejected it.
  
  Two classes, two directions, one package:
  
      value          audit before   cast   audit now
      NaN/+INF/-INF  reject         accept accept
      e5/+e5/.e5     accept         reject reject
      ''/'+'/'.'/'-' reject         reject reject
      1.5            accept         accept accept
  
  The digit is now required in the MANTISSA, and the three specials are exempt
  rather than swept up by the same rule. The specials list is imported from
  `constraints/xsd-cast.ts` rather than restated, so the two sites cannot drift
  apart again by editing one of them.
  
  Practical effect: an IDS document whose `xs:double` enumeration carries `NaN`,
  `+INF` or `-INF` no longer reports `E_RESTRICTION_VALUE_MISMATCH`. Those are in
  the xs:double lexical space and upstream `IDS-Audit-tool` accepts them. One whose
  enumeration carries `e5` now does report it, which upstream does not — a
  deliberate deviation shared with the cast, on the grounds that an exponent with
  no mantissa is not a number.
  
  Completes [#3336](https://github.com/LTplus-AG/ifc-lite/issues/3336); the cast half shipped in [#3339](https://github.com/LTplus-AG/ifc-lite/issues/3339).
- Updated dependencies [[`b02da88`](https://github.com/LTplus-AG/ifc-lite/commit/b02da889d60f720f1b4a868b48be12a95027f6e6), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`82343f7`](https://github.com/LTplus-AG/ifc-lite/commit/82343f75dd2e6029946cbcd0990d3f8fd38a26ad), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`d08e420`](https://github.com/LTplus-AG/ifc-lite/commit/d08e420c9f39e9c0427aba47966cc6acf12642cc), [`140a6d8`](https://github.com/LTplus-AG/ifc-lite/commit/140a6d8541224341835c98028dc75e6a5ccd605d), [`6aa2b76`](https://github.com/LTplus-AG/ifc-lite/commit/6aa2b76d4a988e7ee1fd6bcad7c46a41650704b3), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`96d8f41`](https://github.com/LTplus-AG/ifc-lite/commit/96d8f4126073250e079d7cdc8f77b409e70400e7), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`b7efeac`](https://github.com/LTplus-AG/ifc-lite/commit/b7efeac2195908729d1bf571839e2607f43c8ff7), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`afa717b`](https://github.com/LTplus-AG/ifc-lite/commit/afa717bcf6041ad34085626fcfac321207ce4b81), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`3cd1647`](https://github.com/LTplus-AG/ifc-lite/commit/3cd1647a2918ac27b903cb82bc797c2d2b288ac3), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`b331b49`](https://github.com/LTplus-AG/ifc-lite/commit/b331b4921ff0927ee18bb78f00d2bb6e496219d8), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`3460785`](https://github.com/LTplus-AG/ifc-lite/commit/3460785652f251f3161aa8dd6f1d247750df2715), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`b135862`](https://github.com/LTplus-AG/ifc-lite/commit/b1358623210867daba42ff56e97ff05733bff646), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`ff292b6`](https://github.com/LTplus-AG/ifc-lite/commit/ff292b685a7c663ef3e79928a754667bb919066a)]:
  - @ifc-lite/parser@5.0.0
  - @ifc-lite/encoding@2.2.0
  - @ifc-lite/data@4.0.0

## 1.15.52

### Patch Changes

- [#3339](https://github.com/LTplus-AG/ifc-lite/pull/3339) [`b3921ac`](https://github.com/LTplus-AG/ifc-lite/commit/b3921ac56bb3b8d4522f980009fecb0994ae8acf) Thanks [@louistrue](https://github.com/louistrue)! - `xs:double` now accepts the special literals upstream IDS-Audit-tool accepts.
  
  `literalCastsUnder(value, 'xs:double')` rejected `NaN`, `+INF` and `-INF`, which
  upstream accepts.
  
  The coherence audit was NOT the counterexample this change was first written
  against. Its table carries upstream's pattern, but `isValidLexicalForXsType`
  vetoes any value with no digit before that pattern runs, and none of the three
  specials has a digit. So both sites reject the three specials and agree with each other there, while
  both diverge from upstream.
  
  They do NOT agree everywhere, and the first draft of this changeset said they
  did. Measured: upstream also accepts an exponent-only family (`e5`, `+e5`,
  `.e5`), and the audit's digit veto is SATISFIED by the digit in the exponent, so
  the audit accepts those while the cast rejects them. That split predates this
  change. The audit follow-up has to reconcile both classes, not just the
  specials.
  
  This fixes the cast.
  
  Upstream is the contract here, and it is neither .NET nor XSD. It generates the
  validator as a regex, `^([-+]?[0-9]*\.?[0-9]*([eE][-+]?[0-9]+)?|NaN|\+INF|-INF)$`,
  which takes `+INF` (an XSD 1.1 spelling) while rejecting bare `INF` (the 1.0
  one), and rejects `Infinity` (the .NET one). The coherence table already carried
  that pattern verbatim, behind a veto that suppresses it for these inputs.
  
  A family of deviations is kept and documented at the call site: every part of upstream's
  pattern is optional, so it also matches `""`, `"+"`, `"."`, `"-"`, `"+."` and
  the exponent-only forms. Those fall out of how the regex is written rather than
  being a decision, and accepting an empty string as a double turns a malformed
  IDS literal into a passing constraint. The cast keeps rejecting them. The test
  pins representatives rather than the whole family, and says so.
  
  The docblock claiming these arms mirror `int.TryParse` / `double.TryParse` was
  wrong and is corrected: upstream does not use `TryParse` for this.
- Updated dependencies [[`111b733`](https://github.com/LTplus-AG/ifc-lite/commit/111b733b21915522cf9678fb05d4595ac4a8906e), [`758ed93`](https://github.com/LTplus-AG/ifc-lite/commit/758ed93f24d48dd0067568a1e4b62f9380e9d131)]:
  - @ifc-lite/data@3.5.1

## 1.15.51

### Patch Changes

- [#3269](https://github.com/LTplus-AG/ifc-lite/pull/3269) [`b342063`](https://github.com/LTplus-AG/ifc-lite/commit/b34206376700e5544a908a94d18cf89af9501772) Thanks [@BIMvoice](https://github.com/BIMvoice)! - An IDS property facet on an `IfcDescriptiveMeasure` property can pass again.
  `ifcMeasureToXsdTypes` decides which XSD types an IDS literal must cast under
  before the value comparison runs, and it reached that answer through a
  `*MEASURE` / `*RATIO` suffix heuristic. `IfcDescriptiveMeasure` ends in
  `MEASURE` but is `TYPE IfcDescriptiveMeasure = STRING;` in both IFC4 and
  IFC4X3 — the descriptive-text member of `IfcMeasureValue` — so its literal was
  run through a numeric cast that any descriptive text fails, and the facet
  reported a mismatch even when the stored value equalled the requested one
  character for character.
  
  Three more measures disagreed with their EXPRESS base in the other direction:
  `IfcIntegerCountRateMeasure` is `INTEGER`, not `REAL`, so the gate accepted
  `3.0`; `IfcParameterValue` (`REAL`) and `IfcPositiveInteger` (`INTEGER`) end in
  neither suffix and so got no cast gate at all. All four are now named
  explicitly, and a test re-derives the expectation for every measure the
  `IfcValue` SELECT can reach directly from the EXPRESS schemas, so the table
  cannot drift from them again.

- [#3277](https://github.com/LTplus-AG/ifc-lite/pull/3277) [`78354d9`](https://github.com/LTplus-AG/ifc-lite/commit/78354d9607cee098d34df037299c344b0d1e6103) Thanks [@BIMvoice](https://github.com/BIMvoice)! - An `<xs:restriction>` that declares more than one facet now enforces all of
  them. `parseRestriction` returned the first family it recognised — pattern,
  then enumeration, then bounds/length — and discarded the rest, but XSD facets
  in one restriction are conjunctive. Because the discarded facets are the
  narrowing ones, this reported models as compliant that were not: a value of
  `999` satisfied `minInclusive 10` + `maxInclusive 20` + `pattern \d+`, and
  `"ABCDEFGHIJ"` satisfied `maxLength 3` + `pattern [A-Z]+`, in both cases because
  only the pattern survived parsing.
  
  The parser now builds every family present. The first stays the constraint
  itself, so the `pattern` / `enumeration` / `bounds` switches in the auditor, the
  translation layer and the facet checkers see the shape they already handle; the
  rest ride along in a new optional `and` list that `matchConstraint` requires as
  well. A restriction declaring a single family is unchanged, `and` unset.
  
  Both report paths follow: `formatConstraint`'s expected-value display and
  `describeConstraint`'s human-readable text now name every facet, joined by a new
  `constraints.conjunction` string in each locale, and the mismatch reason points
  at the facet that actually rejected the value. Describing only the primary would
  state a weaker requirement than the one being enforced.
  
  Still unchanged: `xs:totalDigits`, `xs:fractionDigits` and `xs:whiteSpace` are
  not read at all, and the IDS-document auditors under `audit/` inspect only the
  primary family, so a malformed regex or an inverted bound in a sibling facet is
  not linted.

- [#3251](https://github.com/LTplus-AG/ifc-lite/pull/3251) [`846a2ba`](https://github.com/LTplus-AG/ifc-lite/commit/846a2baf2c0df700ab14480509b2ef2446d6d3cd) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix an IDS property check on an `IfcTimeStamp` property never being able to pass.
  
  The strict XSD-cast gate mapped `IfcTimeStamp` to `xs:duration`, alongside
  `IfcDuration`. `IfcTimeStamp` is declared `INTEGER` in every bundled schema — a
  UNIX epoch second — so the literal an author has to write (`1609459200`) failed
  the ISO-8601 duration pattern and the facet returned `PROPERTY_VALUE_MISMATCH`
  whatever the model contained; an actual duration literal (`P1Y2M3D`) passed
  where it should not.
  
  It now answers per schema version, matching what the generated attribute table
  gives the attribute facet for `IfcOwnerHistory.CreationDate`: `xs:integer`
  under IFC2X3, and `xs:integer` / `xs:dateTime` under IFC4 and IFC4X3. A single
  union across versions would have replaced the original false-REJECT with a
  false-ACCEPT on IFC2X3, where an ISO-8601 date-time literal would pass the
  property facet and be rejected by the attribute facet on the same file — the
  disagreement the mapping exists to prevent. Callers with no schema version in
  hand still get the permissive union.

- [#3266](https://github.com/LTplus-AG/ifc-lite/pull/3266) [`302121a`](https://github.com/LTplus-AG/ifc-lite/commit/302121ac7bc9312b1073738b3bbe0956ce452cf4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Recognise `IfcQuantityNumber` instead of relabelling it as a count
  
  IFC4X3 added `IfcQuantityNumber` to the `IfcPhysicalSimpleQuantity` family,
  but `QuantityType` stopped at `Time`, so the parser's lookup fell through to
  its `?? QuantityType.Count` default. The value survived; the type did not. A
  `Number` quantity was exported to Parquet as `Count`, described to IDS as
  `IFCCOUNTMEASURE`, and written back out by the STEP exporter as
  `IFCQUANTITYCOUNT` — a silent entity rewrite on round-trip.
  
  `QuantityType.Number` now exists and the parser, the Parquet and STEP
  exporters, the IDS data-type bridge and the viewer's unit table all carry it.
  A schema-derived test in `@ifc-lite/data` asserts the enum against the
  generated per-version entity tables in both directions, so the next subtype a
  schema regeneration introduces reds rather than falling through.
- Updated dependencies [[`b456e27`](https://github.com/LTplus-AG/ifc-lite/commit/b456e279831dbde5b2889b788aada9bd06ff32b8), [`8092522`](https://github.com/LTplus-AG/ifc-lite/commit/80925228ec72aca31d7e9fa3ab4466895c4b1f66), [`98828c4`](https://github.com/LTplus-AG/ifc-lite/commit/98828c4b004506b6d31546ce93b533fa26e808ea), [`98828c4`](https://github.com/LTplus-AG/ifc-lite/commit/98828c4b004506b6d31546ce93b533fa26e808ea), [`36350e8`](https://github.com/LTplus-AG/ifc-lite/commit/36350e8439af3c52d62d8bb3f6e2daa7bb8d4fa2), [`329008d`](https://github.com/LTplus-AG/ifc-lite/commit/329008d2324204ff39d2ac4a0423add6a60e8907), [`c1490aa`](https://github.com/LTplus-AG/ifc-lite/commit/c1490aa48037c396d014f1dcb9647934fc16e43d), [`38460bd`](https://github.com/LTplus-AG/ifc-lite/commit/38460bd543d6c869db15f867b129db6f965695da), [`e2c67f0`](https://github.com/LTplus-AG/ifc-lite/commit/e2c67f084bfca20ff82460ae54aa80a383fcb39a), [`302121a`](https://github.com/LTplus-AG/ifc-lite/commit/302121ac7bc9312b1073738b3bbe0956ce452cf4), [`08cbf72`](https://github.com/LTplus-AG/ifc-lite/commit/08cbf72dbb3e375d20f703c8c813d4cd873657c1), [`c8049a0`](https://github.com/LTplus-AG/ifc-lite/commit/c8049a0bf464cd1fec7a4cd2aad2f08326e04737), [`c2885ef`](https://github.com/LTplus-AG/ifc-lite/commit/c2885ef575fe57d9bc8e1960bb0ea31cb02f0665), [`bb3fc2c`](https://github.com/LTplus-AG/ifc-lite/commit/bb3fc2c5af754a120b98b545e186303de0fb4951)]:
  - @ifc-lite/parser@4.3.2
  - @ifc-lite/data@3.5.0

## 1.15.50

### Patch Changes

- Updated dependencies [[`224386a`](https://github.com/LTplus-AG/ifc-lite/commit/224386ac9cb1c2d94eca50808cdfdb7e8a3121e5)]:
  - @ifc-lite/parser@4.3.1

## 1.15.49

### Patch Changes

- [#3121](https://github.com/LTplus-AG/ifc-lite/pull/3121) [`ffcc9e6`](https://github.com/LTplus-AG/ifc-lite/commit/ffcc9e6f048cd263a5b70946417c9b6aceec1bec) Thanks [@BIMvoice](https://github.com/BIMvoice)! - IDS numeric comparison no longer takes seconds per entity on a crafted property
  value.
  
  `packages/ids/src/constraints/comparators.ts` decided "is this a strict numeric
  literal?" with `/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/`. On a string that
  **fails** the match, `\d+\.?\d*` retries at every split of the digit run before
  the engine gives up, so the cost is quadratic in the length. Measured here on
  `'-' + '9'.repeat(n) + 'X'`: 26 ms at n=5,000, 413 ms at n=20,000, 3,701 ms at
  n=60,000 — 4x the input for 16x the time.
  
  That input is reachable. `compareNumeric` runs the check on the model side, and
  `matchSimpleValue` / `matchEnumeration` call it once per entity, so an IFC
  property whose value is a long digit run followed by any non-numeric character
  costs that much per entity for the whole model. A validation run against an
  uploaded file could be stalled by the file. Note that a long digit run *without*
  the trailing character matches immediately, which is why this never showed up in
  ordinary use.
  
  Both call sites now use `isWhollyNumeric` from `@ifc-lite/encoding` — the
  hand-written linear scan that already decides this exact language for the CSV
  formula guard. Same three inputs: 0.008 ms, 0.031 ms, 0.090 ms. The scan is also
  cheaper on ordinary values, which matters because this is a per-entity path
  (1e6 calls on `'2022-01-01'`: 42 ms with the regex, 13 ms with the scan), and it
  allocates nothing.
  
  The accepted language is unchanged. `.5`, `5.`, `+.5`, `-5.`, `5.e3` and `1e+5`
  are still numeric literals; `1e`, a lone `+`/`-`/`.`, the empty string,
  whitespace-padded digits, `Infinity`, `NaN`, `0x10`, `1_000` and `2022-01-01`
  are still not. That is pinned by running the removed regex as the oracle over
  every string up to four characters from the alphabet the language is built from
  (69,905 of them), not by a hand-written table. `@ifc-lite/encoding` is a new
  dependency of `@ifc-lite/ids`; it has no dependencies of its own.
  
  Two more copies of the same shape inside this package are bounded the same way,
  on IDS-file literals rather than model values — lower reach, since they run once
  per literal rather than once per entity, but the same cost curve on an uploaded
  IDS file:
  
  - `constraints/xsd-cast.ts` used a byte-identical regex for the `xs:double`
    strict cast; it now calls `isWhollyNumeric` too. 439 ms → under 1 ms at
    n=20,000.
  - `audit/coherence`'s lexical-space table spelled the `xs:double` / `xs:float` /
    `xs:decimal` mantissa `[0-9]*\.?[0-9]*`, two adjacent digit runs with the same
    problem. It is now `[0-9]*(?:\.[0-9]*)?` — the same accepted language,
    including `NaN` / `+INF` / `-INF`, one parse per prefix. 415 ms → under 1 ms at
    the same length.
  
  The IDS numeric tolerance rules and every other comparator are untouched, and
  the buildingSMART IDS corpus stays at 334/334 parity.

- [#3094](https://github.com/LTplus-AG/ifc-lite/pull/3094) [`a8587cc`](https://github.com/LTplus-AG/ifc-lite/commit/a8587cc21c309ebd6c87119cb0d1cd6d1005c281) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Compare a `partOf` parent's `predefinedType` case-sensitively, as the entity facet already does
  
  The IDS XSD gives the `partOf` facet's nested `<entity>` the same complex type an entity facet uses, but the two checkers each wrote out their own copy of the `<predefinedType>` matching rule and the copies had drifted: `entity-facet.ts` compared case-sensitively (enum tokens are uppercase by the IFC schema, and the buildingSMART corpus case `entity/fail-user_defined_types_are_checked_case_sensitively` requires an `IfcWall` carrying `ObjectType = 'waldo'` to fail a facet asking for `WALDO`), while `partof-facet.ts` passed a case-insensitive option on every branch. One and the same (raw enum token, user-defined name, IDS literal) triple therefore got opposite verdicts depending on which facet asked, and a `partOf` requirement whose literal differed from the model only in casing wrongly PASSED.
  
  The rule now lives once, in `facets/predefined-type-match.ts`, and both facets consume its verdict; each still owns only its own failure wording. The diagnostics-free applicability twin `entityFacetPasses`, which held a third copy, calls it too.
  
  No public API change.
- Updated dependencies [[`93b450c`](https://github.com/LTplus-AG/ifc-lite/commit/93b450c1cc0c3cee811625989edb82cf522c70c4), [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330), [`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`f449776`](https://github.com/LTplus-AG/ifc-lite/commit/f4497765cb4e17828ff6ca6b52fb8a96caa2f81f), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729), [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327), [`043e06a`](https://github.com/LTplus-AG/ifc-lite/commit/043e06a05c6625fef91bb17d84e3a3447f1379e3)]:
  - @ifc-lite/parser@4.3.0
  - @ifc-lite/encoding@2.1.0
  - @ifc-lite/data@3.4.1

## 1.15.48

### Patch Changes

- [#2789](https://github.com/LTplus-AG/ifc-lite/pull/2789) [`b4740a1`](https://github.com/LTplus-AG/ifc-lite/commit/b4740a1fb18050c065e8fbd58714626bdf852f00) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add regression tests pinning `PSET_MISSING` and `PARTOF_RELATION_MISSING`
  in `checkRequirement`'s `optional` allowlist (`packages/ids/src/validation/validator.ts`).
  
  Per the IDS spec, `optional` means "if present, must satisfy" -- a
  wholly-absent facet passes, a present-but-wrong facet fails. The allowlist
  that implements this already covered eight failure-type codes, but two of
  them -- `PSET_MISSING` (entity has no property sets at all) and
  `PARTOF_RELATION_MISSING` (entity has no parent under the requested
  relation at all) -- had no test forcing that exact shape, so either could
  be silently dropped from the allowlist without failing `vitest run` or the
  vendored buildingSMART corpus runner. Dropping either causes a
  wrong-direction regression: entities that legitimately have nothing would
  start failing an `optional` requirement instead of passing it.
  
  No production logic changed. This also re-verifies the other six codes in
  the same allowlist (`ATTRIBUTE_MISSING`, `PROPERTY_MISSING`,
  `CLASSIFICATION_MISSING`, `MATERIAL_MISSING`, `PREDEFINED_TYPE_MISSING`,
  `PARTOF_PREDEFINED_TYPE_MISSING`) individually against both suites; all
  six were already pinned by at least one of `vitest run` or
  `npm run test:ids-corpus`.

- [#2897](https://github.com/LTplus-AG/ifc-lite/pull/2897) [`969cff9`](https://github.com/LTplus-AG/ifc-lite/commit/969cff95a77ce4c17a949a93632c8a0378fd3ede) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix an IDS entity facet naming an IFC4-only class (`IfcAirTerminal`, `IfcFilter`, `IfcValve`, …) never matching anything in an IFC2X3 model.
  
  IFC2X3 predates those classes; the same concept there is a generic occurrence class (`IfcFlowTerminal`, `IfcFlowTreatmentDevice`, `IfcFlowController`, …) related to a specific type object (`IfcAirTerminalType`, `IfcFilterType`, `IfcValveType`, …) via `IfcRelDefinesByType`. buildingSMART's IDS spec defines an occurrence/type mapping table so a facet naming the IFC4-only class still matches the equivalent IFC2X3 pair ("the definition of an IDS applicability facet with entity `IfcFilter`, should result in the identification of all `IfcFlowTreatmentDevice` that are associated with a type `IfcFilterType`") — this package implemented no such mapping, so every entity facet using one of the table's 55 aliases against an IFC2X3 model reported zero applicable entities regardless of content. `packages/ids/src/facets/ifc2x3-type-mapping.ts` now carries the table (scoped to IFC2X3 only — IFC4+ already has a dedicated class for every alias), consulted by `checkEntityFacet`, `entityFacetPasses` and the applicability broadphase filter.
  
  Also fix a property facet applied directly to `IfcMaterial` always reporting the property set missing. `IfcMaterialProperties` (IFC4+) / `IfcExtendedMaterialProperties` (IFC2X3) attach property sets straight to the material, not through `IfcRelDefinesByProperties` like every other pset, and `collectAllPropertySets` never read them.
  
  Found via buildingSMART's official IDS conformance corpus (16 test cases added upstream since this repository's [#1685](https://github.com/LTplus-AG/ifc-lite/issues/1685) vendoring, re-synced here): all 6 `pass-` cases covering these two gaps previously failed.
- Updated dependencies [[`79322b6`](https://github.com/LTplus-AG/ifc-lite/commit/79322b6e76049be0df3b07149c711414bd80863e), [`7869a90`](https://github.com/LTplus-AG/ifc-lite/commit/7869a90f35384ceba40b7ce4f3e9fadbe6990fa8), [`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`ad50aa9`](https://github.com/LTplus-AG/ifc-lite/commit/ad50aa9751c31f6895944e26ce19fe8cbbf3018e), [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa), [`5254699`](https://github.com/LTplus-AG/ifc-lite/commit/52546994268440a468de81ce6ac0b385e6ef73d7), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2)]:
  - @ifc-lite/parser@4.2.0
  - @ifc-lite/data@3.4.0

## 1.15.47

### Patch Changes

- Updated dependencies [[`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`5086c57`](https://github.com/LTplus-AG/ifc-lite/commit/5086c5729b6ae8ad967aafa91d96dfdb37327599)]:
  - @ifc-lite/parser@4.1.0

## 1.15.46

### Patch Changes

- Updated dependencies [[`cd72412`](https://github.com/LTplus-AG/ifc-lite/commit/cd724127245fcb767894642cd0994baaba88ff7d)]:
  - @ifc-lite/parser@4.0.3

## 1.15.45

### Patch Changes

- Updated dependencies [[`02079a6`](https://github.com/LTplus-AG/ifc-lite/commit/02079a66042a6e446b9f83f656685f6056020718)]:
  - @ifc-lite/data@3.3.0

## 1.15.44

### Patch Changes

- Updated dependencies [[`7ee619f`](https://github.com/LTplus-AG/ifc-lite/commit/7ee619f8c6a7490982136d5677674f4f6355a568), [`1de1696`](https://github.com/LTplus-AG/ifc-lite/commit/1de16969db1c56f4901e4af49da74085bae3b3fe)]:
  - @ifc-lite/parser@4.0.2
  - @ifc-lite/data@3.2.4

## 1.15.43

### Patch Changes

- Updated dependencies [[`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171)]:
  - @ifc-lite/data@3.2.3
  - @ifc-lite/parser@4.0.1

## 1.15.42

### Patch Changes

- [#2282](https://github.com/LTplus-AG/ifc-lite/pull/2282) [`79781f5`](https://github.com/LTplus-AG/ifc-lite/commit/79781f57c50bbc9641516a42d0de53e5b9d89932) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `optional` requirements incorrectly failing when a nested `predefinedType` constraint is checked against an entity (or, for `partOf`, a related entity) that has no predefined type at all.

  Per IDS semantics, `optional` means "if present, must satisfy" — a wholly absent attribute passes, same as `ATTRIBUTE_MISSING`/`PROPERTY_MISSING`/etc. already do. `PREDEFINED_TYPE_MISSING` and `PARTOF_PREDEFINED_TYPE_MISSING` were left out of that "wholly absent" allow-list, so an `optional` entity or `partOf` requirement with a `predefinedType` sub-constraint reported `fail` instead of `pass` whenever the target had no predefined type data — the opposite of what `optional` promises.

- [#2316](https://github.com/LTplus-AG/ifc-lite/pull/2316) [`403f448`](https://github.com/LTplus-AG/ifc-lite/commit/403f4485c21b9928f16566fa482c170f230852b0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a false FAIL on `partOf` requirements whose nested `entity.predefinedType` constraint asks for the literal `USERDEFINED` token against a parent that also carries a custom name.

  `getAncestors` sourced `ParentInfo.predefinedType` from `getObjectType`, which collapses a `USERDEFINED` raw enum to the accompanying user-defined name (e.g. `ObjectType`/`ElementType`). A spec requiring predefinedType `USERDEFINED` on the parent then compared that literal against the custom name instead of the raw token, and failed — even though `entity-facet.ts`'s direct entity check accepts exactly this case via its raw-token-first, user-name-fallback match.

  `ParentInfo` now carries the raw `PredefinedType` token separately from the user-defined name (`objectType`), and `partof-facet.ts`'s predefinedType match mirrors `entity-facet.ts`'s two-branch logic: raw token first, falling back to the user-defined name only when the raw token is `USERDEFINED`.

- Updated dependencies [[`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`2e16736`](https://github.com/LTplus-AG/ifc-lite/commit/2e167367037fa3b5d1d2d5d26dd4fb7ac169e2f5), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6), [`958aef1`](https://github.com/LTplus-AG/ifc-lite/commit/958aef125743682da75c3da7b41991abd9d36d32), [`de7bd04`](https://github.com/LTplus-AG/ifc-lite/commit/de7bd04619a43a32900b188e0507b95e7542d8c8), [`09d67c7`](https://github.com/LTplus-AG/ifc-lite/commit/09d67c780bf68f58dec3f77920927857c752f8da)]:
  - @ifc-lite/data@3.2.2
  - @ifc-lite/parser@4.0.0

## 1.15.41

### Patch Changes

- Updated dependencies [[`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47), [`3c2ffa6`](https://github.com/LTplus-AG/ifc-lite/commit/3c2ffa6a1bd0a04d3d73e2ea7c0fb1a2233599a9)]:
  - @ifc-lite/data@3.2.1
  - @ifc-lite/parser@3.15.1

## 1.15.40

### Patch Changes

- Updated dependencies [[`d008604`](https://github.com/LTplus-AG/ifc-lite/commit/d0086043fa88f488d19942ffe9241d80bab4be6a)]:
  - @ifc-lite/parser@3.15.0

## 1.15.39

### Patch Changes

- Updated dependencies [[`c65bdbe`](https://github.com/LTplus-AG/ifc-lite/commit/c65bdbe033494e71e35e0222895fa1d017f0fd76)]:
  - @ifc-lite/parser@3.14.0

## 1.15.38

### Patch Changes

- Updated dependencies [[`a2ca053`](https://github.com/LTplus-AG/ifc-lite/commit/a2ca0535c14cd1bf9d55713584766dff55430158), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841)]:
  - @ifc-lite/parser@3.13.0
  - @ifc-lite/data@3.2.0

## 1.15.37

### Patch Changes

- [#1968](https://github.com/LTplus-AG/ifc-lite/pull/1968) [`0571583`](https://github.com/LTplus-AG/ifc-lite/commit/05715834ce94a1f8e5dc20d6a60b7468190c2e88) Thanks [@louistrue](https://github.com/louistrue)! - Fix type-inherited properties disappearing when the occurrence carries a property set of the same name ([#1913](https://github.com/LTplus-AG/ifc-lite/issues/1913)).

  IFC inherits type properties **per property**, not per property set. An occurrence and its `IfcTypeProduct` routinely both carry a set of the same name holding different properties — `Pset_CoveringCommon` with `IsExternal`/`Reference` on an `IfcCovering` and `SurfaceSpreadOfFlame`/`Combustible`/`ThermalTransmittance` on its `IfcCoveringType` is a plain Revit export. Both the IDS bridge and the viewer's Lens adapter treated a name collision as "occurrence replaces type" and dropped the entire inherited set, making every type-only property in it invisible.

  For IDS that meant a property that is present, and that other tools resolve, was reported missing: `Property "SurfaceSpreadOfFlame" not found in "Pset_CoveringCommon". Available: Pset_CoveringCommon.IsExternal, Pset_CoveringCommon.Reference`. For Lens it silently removed those properties from grouping and filtering.

  `@ifc-lite/parser` gains `mergeInheritedPropertySets(ownSets, inheritedSets)`, which unions the two per property with the occurrence winning on a property-name collision (the more specific definition), matching `IfcRelDefinesByType` semantics. Both consumers now use it, so the rule has one home rather than two divergent copies. Neither input is mutated — cached extractor results stay intact.

  Only the collision case changes. A type set whose name the occurrence does not use was already appended and still is; a property defined on both sides still resolves to the occurrence's value; a property on neither side is still absent.

- Updated dependencies [[`0571583`](https://github.com/LTplus-AG/ifc-lite/commit/05715834ce94a1f8e5dc20d6a60b7468190c2e88)]:
  - @ifc-lite/parser@3.12.0

## 1.15.36

### Patch Changes

- Updated dependencies [[`9a7b5a2`](https://github.com/LTplus-AG/ifc-lite/commit/9a7b5a2fc1bb85ce60e954ccf7819829e43431d6)]:
  - @ifc-lite/data@3.1.0

## 1.15.35

### Patch Changes

- Updated dependencies [[`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`6842c56`](https://github.com/LTplus-AG/ifc-lite/commit/6842c56c72065fd9f43ac282cacb766b7808c282), [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336)]:
  - @ifc-lite/data@3.0.0
  - @ifc-lite/parser@3.11.0

## 1.15.34

### Patch Changes

- Updated dependencies [[`3441fb9`](https://github.com/LTplus-AG/ifc-lite/commit/3441fb9e902daea8ed7d6f1a692e75618bbecb7e)]:
  - @ifc-lite/data@2.8.0
  - @ifc-lite/parser@3.10.1

## 1.15.33

### Patch Changes

- [#1795](https://github.com/LTplus-AG/ifc-lite/pull/1795) [`613a1bf`](https://github.com/LTplus-AG/ifc-lite/commit/613a1bf6e8f6b3678ce6bd214e746e82dd11f73d) Thanks [@louistrue](https://github.com/louistrue)! - IDS validation on server-parsed models now sees type-inherited property sets ([#1787](https://github.com/LTplus-AG/ifc-lite/issues/1787)). The bridge's `appendInheritedPropertySets` resolved type psets only via `extractTypePropertiesOnDemand`, which bails on the empty `source` buffer of a server-parsed store — so a facet checking a property that lives on the element's `IfcTypeProduct` (rather than the instance) passed on the in-browser path but was invisible on the server path. It now falls back to the prebuilt property table keyed by the type id (resolved through `IfcRelDefinesByType`), mirroring the Lists server-path type fallback. No wire or cache change; the WASM path is unaffected (guarded on empty `source`).

- [#1762](https://github.com/LTplus-AG/ifc-lite/pull/1762) [`05c8bdf`](https://github.com/LTplus-AG/ifc-lite/commit/05c8bdf348c5afae8978293cd324d45104e24940) Thanks [@louistrue](https://github.com/louistrue)! - Material association hardening (follow-up to [#1755](https://github.com/LTplus-AG/ifc-lite/issues/1755)):

  - **Multiple `IfcRelAssociatesMaterial` per element** are no longer lost. New `resolveAllMaterialDefIds` / `extractAllMaterialsOnDemand` surface every association (relationship-graph backed, ordered by rel express id). The single-entry `onDemandMaterialMap` "primary" is now deterministic — the association with the LOWEST rel express id wins — and the viewer cache rebuild applies the same rule, so a cache load can no longer disagree with a fresh parse. Models where the old last-wins rule picked a later association may report a different primary material in single-value surfaces (MCP/CLI/SDK).
  - `buildMaterialUsageIndex` lists elements under EVERY associated material, so the By Material tab and per-material totals include secondary associations.
  - `extractMaterialPropertiesOnDemand` aggregates `Pset_Material*` across all associations instead of only the primary.
  - **IDS**: material facets now check every association — a requirement satisfied only by an element's second association no longer false-fails.
  - **Constituent-set fractions**: constituents without an authored `Fraction` receive an equal share of the unallocated remainder instead of weight 0, so they contribute to per-material quantity totals.

- [#1785](https://github.com/LTplus-AG/ifc-lite/pull/1785) [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90) Thanks [@louistrue](https://github.com/louistrue)! - IDS validation on server-parsed models now matches candidate values for multi-valued properties (enumerated / bounded / list / table), for INSTANCE-attached properties, identically to the in-browser path ([#1766](https://github.com/LTplus-AG/ifc-lite/issues/1766)). The server emits the same `values[]` candidate array `parsePropertyValue` produces — enumerated/list members, bounded lower/upper/setPoint (deduped), table defining-then-defined values — as a JSON-encoded nullable `values_json` column (data-model cache v4 → v5, sparse: only multi-value rows). The decoder parses it, `convertServerDataModel`'s `materializeProp` attaches it to the property entry, and the existing IDS bridge (`projectProperty` → facet `candidateValues`) consumes it unchanged, so a facet passes when the constraint matches ANY candidate (not just the joined display value). `@ifc-lite/data`'s `Property` gains an optional `values?: string[]`.

- Updated dependencies [[`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0), [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72), [`05c8bdf`](https://github.com/LTplus-AG/ifc-lite/commit/05c8bdf348c5afae8978293cd324d45104e24940), [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90), [`6102a22`](https://github.com/LTplus-AG/ifc-lite/commit/6102a222a6a71afcdab89855f1dcfa9437d3994f)]:
  - @ifc-lite/data@2.7.0
  - @ifc-lite/parser@3.10.0

## 1.15.32

### Patch Changes

- Updated dependencies [[`7ef3622`](https://github.com/LTplus-AG/ifc-lite/commit/7ef36225d863ec64dfb254cf0767d4ab9d034849), [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`0d400ed`](https://github.com/LTplus-AG/ifc-lite/commit/0d400edd61a71108c2affd0923fb561affbfe9fe), [`564a800`](https://github.com/LTplus-AG/ifc-lite/commit/564a800e997322d863aac84127497ef4f8310ac3), [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7)]:
  - @ifc-lite/parser@3.9.1
  - @ifc-lite/data@2.6.0

## 1.15.31

### Patch Changes

- Updated dependencies [[`ae6079f`](https://github.com/LTplus-AG/ifc-lite/commit/ae6079f0d2d8a3dbc923dfd468817c7f3e2f9b4a)]:
  - @ifc-lite/parser@3.9.0

## 1.15.30

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/parser@3.8.5

## 1.15.29

### Patch Changes

- Updated dependencies [[`422d47d`](https://github.com/LTplus-AG/ifc-lite/commit/422d47dde37c7168ce4a547fc0a4f966649c1762)]:
  - @ifc-lite/data@2.5.3
  - @ifc-lite/parser@3.8.4

## 1.15.28

### Patch Changes

- Updated dependencies [[`ec53138`](https://github.com/LTplus-AG/ifc-lite/commit/ec53138f252578253b55e1caf28a23dc9cc61de9)]:
  - @ifc-lite/parser@3.8.3

## 1.15.27

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243)]:
  - @ifc-lite/data@2.5.2
  - @ifc-lite/parser@3.8.2

## 1.15.26

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/data@2.5.1
  - @ifc-lite/parser@3.8.1

## 1.15.25

### Patch Changes

- Updated dependencies [[`d758460`](https://github.com/LTplus-AG/ifc-lite/commit/d758460dce1a564286a9af5579b0a2ba72dfa81d)]:
  - @ifc-lite/data@2.5.0
  - @ifc-lite/parser@3.8.0

## 1.15.24

### Patch Changes

- Updated dependencies [[`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47), [`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47)]:
  - @ifc-lite/parser@3.7.0
  - @ifc-lite/data@2.4.0

## 1.15.23

### Patch Changes

- Updated dependencies [[`d7a3205`](https://github.com/LTplus-AG/ifc-lite/commit/d7a3205524e023f936b29ee1bc113d1d10e3b0b1)]:
  - @ifc-lite/parser@3.6.0

## 1.15.22

### Patch Changes

- Updated dependencies [[`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229)]:
  - @ifc-lite/data@2.3.0
  - @ifc-lite/parser@3.5.2

## 1.15.21

### Patch Changes

- bc1d2b0: Fix three IDS-validator false positives that flagged valid IDS documents and (in
  one case) blocked model validation entirely.

  **Type-entity property applicability (#1441).** A standard occurrence pset is
  equally applicable to its companion type entity — IFC lets the same pset attach
  to either the occurrence or its type. The audit's applicability cross-check only
  matched occurrence subtypes, so an IDS that targets type entities (e.g.
  `IfcActuatorType`) with an element pset (e.g. `Pset_ManufacturerTypeInformation`,
  declared applicable only to `IfcElement`) was wrongly reported as
  `E_IFC_PROP_NOT_IN_PSET`. Because that is an `error`, it disabled the Run
  Validation button. The check now expands a pset's applicable occurrence classes
  with their companion type entities (via the authoritative `typeEntity` link, with
  a schema-validated `<Occurrence>Type` naming fallback for IFC2X3, whose rows omit
  the link).

  **Quantity sets in IFC4/IFC2X3 (#1442).** The upstream schema data only
  enumerates `Qto_*` quantity sets for IFC4X3, so IFC2X3/IFC4 carry no quantity-set
  rows at all and a standard set such as `Qto_SpaceBaseQuantities` tripped the
  reserved-prefix warning (`W_IFC_PSET_RESERVED_PREFIX`). The reserved-prefix check
  now only fires for a `Qto_*` name when the schema version actually has
  quantity-set coverage to check against — without that data we cannot tell an
  authoring typo from a real standard set, so suppressing the warning is the honest
  choice. `Pset_*` coverage is complete, so bogus `Pset_*` names still warn in every
  version, and bogus `Qto_*` names still warn in IFC4X3.

  **Empty requirements on a prohibited spec (#1444).** A prohibited specification
  (`<applicability maxOccurs="0">`) asserts that no entity matches and the IDS spec
  requires its requirements to be empty, yet the audit warned "specification has no
  <requirements>". The warning is now suppressed when the applicability declares an
  explicit numeric `maxOccurs` (prohibited `0` or a bounded count), where the
  cardinality itself is the assertion. Default-cardinality specs with no
  requirements still warn.

## 1.15.20

### Patch Changes

- Updated dependencies [[`d567c4e`](https://github.com/LTplus-AG/ifc-lite/commit/d567c4eb55edf7f2e68f67709c3716cda0bf5360)]:
  - @ifc-lite/parser@3.5.1

## 1.15.19

### Patch Changes

- Updated dependencies [[`8a4ce69`](https://github.com/LTplus-AG/ifc-lite/commit/8a4ce694ea1d8c1b0f25310f8a1addb3ff649f14)]:
  - @ifc-lite/parser@3.5.0

## 1.15.18

### Patch Changes

- Updated dependencies [[`f746659`](https://github.com/LTplus-AG/ifc-lite/commit/f746659ada2c918d88ea8458240e5d91b3f348f4)]:
  - @ifc-lite/parser@3.4.1

## 1.15.17

### Patch Changes

- Updated dependencies [[`297ae7b`](https://github.com/LTplus-AG/ifc-lite/commit/297ae7bc232519fe06a25d6ea20f39290e8a7ed2)]:
  - @ifc-lite/parser@3.4.0

## 1.15.16

### Patch Changes

- Updated dependencies [[`39400ee`](https://github.com/LTplus-AG/ifc-lite/commit/39400ee5bb48c1554656e1ac7aaf8a06ba2274cf)]:
  - @ifc-lite/parser@3.3.2

## 1.15.15

### Patch Changes

- Updated dependencies [[`b6acbc4`](https://github.com/LTplus-AG/ifc-lite/commit/b6acbc4b84bcdb4a2d774515200d27edd7e831cb)]:
  - @ifc-lite/data@2.2.0

## 1.15.14

### Patch Changes

- [#1210](https://github.com/LTplus-AG/ifc-lite/pull/1210) [`249761a`](https://github.com/LTplus-AG/ifc-lite/commit/249761ab7f1d51ce46b3058b595a6fad7c26db7e) Thanks [@louistrue](https://github.com/louistrue)! - Accept the IDS `partOf` facet's merged voids/fills relation. The IDS XSD
  enumerates `IFCRELVOIDSELEMENT IFCRELFILLSELEMENT` as a single
  space-separated token (the two relations were merged upstream), but it was
  flagged as an invalid relation on import and silently collapsed to
  voids-only. It is now recognised end-to-end: the parser preserves the
  combined relation, the schema auditor accepts it, and the ancestor walk
  follows both the fills and voids edges so an element reaches its host
  building element through the opening. Fixes [#1205](https://github.com/LTplus-AG/ifc-lite/issues/1205).
- Updated dependencies [[`249761a`](https://github.com/LTplus-AG/ifc-lite/commit/249761ab7f1d51ce46b3058b595a6fad7c26db7e)]:
  - @ifc-lite/data@2.1.1

## 1.15.13

### Patch Changes

- Updated dependencies [[`d5aa38d`](https://github.com/LTplus-AG/ifc-lite/commit/d5aa38db57e90ecd69512cfad426a902a0eccebf)]:
  - @ifc-lite/parser@3.3.1

## 1.15.12

### Patch Changes

- Updated dependencies [[`bfd9004`](https://github.com/LTplus-AG/ifc-lite/commit/bfd9004daa17f481a7b33b5c3c11f620e6cd894d), [`248f2c0`](https://github.com/LTplus-AG/ifc-lite/commit/248f2c09a4d61fa27dfeaba5511a2a641d4cd278), [`ddae2b0`](https://github.com/LTplus-AG/ifc-lite/commit/ddae2b0024f071d00f9e6e4b77e0be3965412ec3)]:
  - @ifc-lite/data@2.1.0
  - @ifc-lite/parser@3.3.0

## 1.15.11

### Patch Changes

- [#1102](https://github.com/LTplus-AG/ifc-lite/pull/1102) [`25ecce8`](https://github.com/LTplus-AG/ifc-lite/commit/25ecce854d0eaa378228224bb8b786eb5a81dc21) Thanks [@louistrue](https://github.com/louistrue)! - Fix IDS `xs:pattern` value-restriction matching ([#1100](https://github.com/LTplus-AG/ifc-lite/issues/1100), [#1101](https://github.com/LTplus-AG/ifc-lite/issues/1101)).

  - Pattern facets now match the lexical form of the value gated by the
    restriction's `@base`, so `<restriction base="xs:decimal"><pattern value="^.*$"/>`
    ("any decimal value present") passes on numeric properties instead of
    failing every one. A number under an `xs:string` base (or a boolean
    under a numeric base) is still a type mismatch, matching the
    buildingSMART corpus.
  - XSD `\p{...}` / `\P{...}`, `\d`, `\w`, `\i`, `\c` are now translated to
    their Unicode equivalents (compiled with the `u` flag) via a single
    shared translator, so e.g. `\p{L}+` no longer wrongly matches digits.
    The translator is character-class aware (`[\w]` → `[\p{L}\p{Nd}]`) and
    approximates constructs JS can't model (Unicode block escapes,
    char-class subtraction) permissively rather than rejecting valid values.

## 1.15.10

### Patch Changes

- Updated dependencies [[`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`da1999f`](https://github.com/LTplus-AG/ifc-lite/commit/da1999fc6e482fa3d668b9aa98a840d2bb838112)]:
  - @ifc-lite/parser@3.2.0
  - @ifc-lite/data@2.0.3

## 1.15.9

### Patch Changes

- [#1063](https://github.com/LTplus-AG/ifc-lite/pull/1063) [`5b62de7`](https://github.com/LTplus-AG/ifc-lite/commit/5b62de78ef135ef47893d15c3e11b52b47d29d57) Thanks [@louistrue](https://github.com/louistrue)! - fix(ids): accept IFCLABEL for enumerated standard pset properties in the IDS audit.

  The audit flagged `W_IFC_DATATYPE_MISMATCH` for any dataType declared on a
  standard enumerated property (e.g. `Pset_ProjectCommon.ProjectType`,
  `Pset_Address.Purpose`) because enumeration kinds carry no dataType in the
  generated pset definitions. PEnum values serialize as IfcLabel, so IFCLABEL
  is the canonical IDS dataType — upstream IdsLib's `HasDataTypes` maps
  `EnumerationPropertyType` to `["IFCLABEL"]`, and authoring tools (ACCA
  usBIM.IDS, IDSedit) emit IFCLABEL for these properties. A genuinely wrong
  dataType on an enumerated property still errors, and the message now names
  the expected type instead of "typed enumeration".

  Property shapes with no known backing type (e.g. table values) are now
  skipped instead of mismatching against every declaration, matching upstream
  behavior when `HasDataTypes` returns false.

## 1.15.8

### Patch Changes

- [#1055](https://github.com/LTplus-AG/ifc-lite/pull/1055) [`594b90c`](https://github.com/LTplus-AG/ifc-lite/commit/594b90c99cf5e2bc40735232e0b02691be7b2ed1) Thanks [@louistrue](https://github.com/louistrue)! - fix(ids): make IDS validation usable on large models with code-list IDS packs.

  Validating a 550k-entity model against an 848-spec IDS document took ~19
  minutes of CPU, produced multi-GB reports, and the CLI then hung forever
  after printing its results. Four root fixes:

  - parser: `yieldToEventLoop` leaked one open `MessageChannel` per yield;
    in Node an open `MessagePort` holds a libuv handle, so every CLI command
    on a large file kept the process alive after completion. Ports now close
    (helper consolidated into one shared module).
  - ids: `validateIDS` wraps the accessor in a per-run memoizing cache so
    property sets / types / attributes are extracted once per entity instead
    of once per entity _per specification_ (O(specs×entities) source
    re-parses → O(entities)). Enumeration constraints additionally compile
    into exact-match sets (real-world code lists carry 800+ values).
  - ids: per-entity result strings are now bounded — enumeration constraints
    render at most 10 values in failure messages, and the entity-independent
    requirement description is formatted once per requirement instead of per
    entity result (reports for failing models dropped from GBs to MBs).
  - cli: `ifc-lite ids` now uses the canonical `@ifc-lite/ids/bridge`
    accessor (the drifted local copy missed type-inherited property sets),
    reports real progress (`spec 312/848 (37%)` instead of
    `undefined (undefined/undefined)`), and skips retaining passing entity
    results for human-readable output (`--json` is unchanged).

  Behavior change (intentional): the CLI's PASS/FAIL verdict and exit code
  now come from the validator's per-spec status, which counts
  cardinality-only failures — a `minOccurs="1"` specification that matches
  zero entities now correctly FAILs (exit 1) where it previously passed
  silently. `bim.ids.summarize` likewise prefers the per-spec status when
  the report carries one, so `--json` and text mode agree on the verdict.

  Measured on the same model + IDS pack: 848 specs 19min→2min, 117 specs
  3.4min→12s, both with a clean exit instead of a hang.

- Updated dependencies [[`594b90c`](https://github.com/LTplus-AG/ifc-lite/commit/594b90c99cf5e2bc40735232e0b02691be7b2ed1)]:
  - @ifc-lite/parser@3.1.3

## 1.15.7

### Patch Changes

- Updated dependencies [[`f4ad10f`](https://github.com/LTplus-AG/ifc-lite/commit/f4ad10f2fef12e720b0966060a928d0a4e2b32b1)]:
  - @ifc-lite/parser@3.1.2

## 1.15.6

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/data@2.0.2
  - @ifc-lite/parser@3.1.1

## 1.15.5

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

- Updated dependencies [[`b33e1f7`](https://github.com/LTplus-AG/ifc-lite/commit/b33e1f7c4706fe4b0d850d3da782ea84267dd525), [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0), [`ca293ed`](https://github.com/LTplus-AG/ifc-lite/commit/ca293ed7080495b29dd555b191ae0095ff267e4b)]:
  - @ifc-lite/parser@3.1.0
  - @ifc-lite/data@2.0.1

## 1.15.4

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/parser@3.0.0
  - @ifc-lite/data@2.0.0

## 1.15.3

### Patch Changes

- Updated dependencies [[`bdb9978`](https://github.com/LTplus-AG/ifc-lite/commit/bdb997842fe38627fefbcddf250fc0136289bc84)]:
  - @ifc-lite/parser@2.4.2

## 1.15.2

### Patch Changes

- Updated dependencies [[`bfb5e1b`](https://github.com/louistrue/ifc-lite/commit/bfb5e1bdc917ab771de4540b6c5686b9fb0e5fa7)]:
  - @ifc-lite/parser@2.4.1

## 1.15.1

### Patch Changes

- Updated dependencies [[`2ab0e4c`](https://github.com/louistrue/ifc-lite/commit/2ab0e4c0eafc21feb22bfc7cd96c467b8b9ff599)]:
  - @ifc-lite/parser@2.4.0
  - @ifc-lite/data@1.17.0

## 1.15.0

### Minor Changes

- [#623](https://github.com/louistrue/ifc-lite/pull/623) [`7c85376`](https://github.com/louistrue/ifc-lite/commit/7c853760ef96e6f0f88ebdc29c17aefae724ff43) Thanks [@louistrue](https://github.com/louistrue)! - Add `auditIDSDocument` and `auditIDSStructure` for in-process IDS document
  correctness checking — full parity with buildingSMART/IDS-Audit-tool.
  **The auditor passes all 54 fixtures of the upstream `testing.shared/`
  regression corpus** (100% parity).

  The auditor runs five configurable phases against any IDS document:

  - **Parse** — wraps `parseIDS` in a permissive shim that returns
    `IDSAuditIssue`s instead of throwing, strips UTF-8 BOM that xmldom
    rejects, and surfaces a parsed document even when later phases fail.
  - **XSD shape** — walks the raw XML DOM against the IDS 1.0 XSD's
    element shapes (mirrors upstream's `IdsXmlNode.cs` approach: per-
    element allowed-attribute and allowed-child tables encoded from
    `Resources/XsdSchemas/ids.xsd`). Catches unknown attributes and
    child elements anywhere in the document — the only way to flag the
    upstream `xsdFailure.ids` fixture without pulling in a generic XSD
    validator.
  - **XSD field** — required attributes, enum membership, and
    `xsi:schemaLocation` URL validation against the recognised IDS schemas
    (Report 107). Each whitespace-separated `@ifcVersion` token is checked
    individually, so silently-dropped invalid tokens (e.g.
    `IFC2X3 INVALIDIFCVERSION`) get flagged.
  - **IFC schema cross-check** — entity names, predefined types (incl.
    enumeration and pattern restrictions), property-set / property names,
    attribute names + value-type compatibility (Report 102 — `<value>`
    constraints on complex/entity-typed attributes are an error),
    attribute inheritance via the EXPRESS chain, partOf relations with
    per-version member/owner subtype verification, and
    classifiable/materializable applicability checks. Backed by the full
    schema tables in `@ifc-lite/data` (2711 entities, 1485 psets, 7624
    properties, 390 dataTypes, 2765 attribute rows).
  - **Coherence** — empty xs:enumerations, inverted bounds, `xs:length` /
    `xs:minLength` / `xs:maxLength` restrictions, full XSD regex semantics
    (`\i`, `\c`, `\d`, `\w` and negations translated to JS Unicode
    property escapes — see `audit/coherence/regex.ts`, ported from
    upstream `XmlRegex.cs`; char-class subtraction warns), inverted
    spec-level cardinality, and Report 202 cardinality coherence —
    `optional` property requires `@dataType`, `prohibited` property
    forbids it, `optional` material/classification require non-empty
    value, etc.

  Issues use stable string-literal codes (`E_IFC_ENTITY_UNKNOWN`,
  `W_IFC_PSET_RESERVED_PREFIX`, `E_RESTRICTION_RANGE`,
  `E_XSD_SCHEMA_LOCATION`, `E_IFC_DATATYPE_UNKNOWN`,
  `E_RESTRICTION_BASE_MISMATCH`, …) so consumers can dispatch on them
  programmatically. Severity buckets (`error`, `warning`, `info`) drive
  the aggregate `IDSAuditReport.status`.

  Three non-breaking parser additions support the auditor:

  - `IDSPartOfFacet.rawRelation` — the original `@relation` attribute when
    it didn't normalise to a recognised `PartOfRelation`.
  - `IDSSpecification.ifcVersionRaw` — the original `@ifcVersion` attribute,
    so the auditor can flag tokens the parser silently dropped.
  - `IDSDocument.schemaLocation` — the root `xsi:schemaLocation` value,
    used by the XSD audit to flag references to non-IDS schemas.

  Two parser corrections aligning with IDS 1.0:

  - `<property>` `dataType` is now correctly read from the **XML attribute**
    (`<property dataType="IFCLABEL">`) per IDS 1.0, with fallback to the
    legacy 0.9.7 child-element form. This had previously made every
    upstream fixture's `dataType` invisible to checks.
  - Requirement-facet `cardinality="required|optional|prohibited"` is
    honoured per IDS 1.0, with fallback to the older `minOccurs/maxOccurs`
    encoding.

  Plus a UTF-8 BOM fix in the parser — many real-world IDS files saved by
  Windows tooling include a BOM that xmldom otherwise rejects.

  A full 54-fixture regression suite copied from
  buildingSMART/IDS-Audit-tool's `testing.shared/` corpus (MIT) is
  included under `packages/ids/src/audit/__fixtures__/`.

### Patch Changes

- Updated dependencies [[`7c85376`](https://github.com/louistrue/ifc-lite/commit/7c853760ef96e6f0f88ebdc29c17aefae724ff43)]:
  - @ifc-lite/data@1.16.0

## 1.14.11

### Patch Changes

- [#615](https://github.com/louistrue/ifc-lite/pull/615) [`7a7cf79`](https://github.com/louistrue/ifc-lite/commit/7a7cf79c181004f9974bd303181aeeaa97d6869d) Thanks [@louistrue](https://github.com/louistrue)! - Add `@xmldom/xmldom` as a runtime fallback for environments where the
  global `DOMParser` is undefined (Node.js, Web Workers without DOM,
  embedded contexts). Browser builds keep using the native `DOMParser` —
  the xmldom fallback is loaded dynamically only when needed, so the
  browser bundle is unaffected. Also surface fatal xmldom v0.9 ParseError
  exceptions as a clear `Failed to parse IDS XML` error instead of letting
  them bubble unannotated.

## 1.14.10

### Patch Changes

- Updated dependencies [[`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162)]:
  - @ifc-lite/data@1.15.2

## 1.14.9

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/data@1.15.1

## 1.14.8

### Patch Changes

- Updated dependencies [[`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7), [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7)]:
  - @ifc-lite/data@1.15.0

## 1.14.7

### Patch Changes

- Updated dependencies [[`113bafc`](https://github.com/louistrue/ifc-lite/commit/113bafc07436c809a8cb24d8682cf63ae5ed99e9)]:
  - @ifc-lite/data@1.14.6

## 1.14.6

### Patch Changes

- Updated dependencies [[`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515)]:
  - @ifc-lite/data@1.14.5

## 1.14.5

### Patch Changes

- Updated dependencies [[`d2ebb34`](https://github.com/louistrue/ifc-lite/commit/d2ebb3457e261934df41c8f7f647531de6198078)]:
  - @ifc-lite/data@1.14.4

## 1.14.4

### Patch Changes

- [#354](https://github.com/louistrue/ifc-lite/pull/354) [`3f212f1`](https://github.com/louistrue/ifc-lite/commit/3f212f1e24b896cbc6ff63444c02635a1128ba3f) Thanks [@louistrue](https://github.com/louistrue)! - Fix IDS applicability parsing and cardinality validation for prohibited specifications

## 1.14.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.3

## 1.14.2

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.2

## 1.14.1

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [[`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8)]:
  - @ifc-lite/data@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies [[`6c43c70`](https://github.com/louistrue/ifc-lite/commit/6c43c707ead13fc482ec367cb08d847b444a484a)]:
  - @ifc-lite/data@1.7.0

## 1.6.0

### Minor Changes

- Initial tracked version
