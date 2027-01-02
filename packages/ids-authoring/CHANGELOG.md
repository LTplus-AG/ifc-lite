# @ifc-lite/ids-authoring

## 0.4.11

### Patch Changes

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.
- Updated dependencies [[`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160)]:
  - @ifc-lite/ids@5.2.0

## 0.4.10

### Patch Changes

- Updated dependencies [[`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf)]:
  - @ifc-lite/ids@5.1.4
  - @ifc-lite/data@7.6.1

## 0.4.9

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@5.1.3

## 0.4.8

### Patch Changes

- [#15804](https://github.com/LTplus-AG/ifc-lite/pull/15804) [`56a01ca`](https://github.com/LTplus-AG/ifc-lite/commit/56a01ca2281a9f838264e90c989c20a1ef0e759f) Thanks [@louistrue](https://github.com/louistrue)! - Speed up large-pack IDS diffing, re-identification, patch generation, and three-way merging with identical results and ordering. Exact-key matching steps now use hash-indexed lookups with preserved tie-breaking, similarity matching precomputes facet keys once per unmatched node, patch reordering checks in-place indices directly instead of rescanning specifications and reallocating section arrays, and three-way merge list ordering, delete-versus-edit conflict grouping, and sidecar reconciliation use indexed lookups instead of scanning all nodes per entry.

- [#15768](https://github.com/LTplus-AG/ifc-lite/pull/15768) [`4c5d2f2`](https://github.com/LTplus-AG/ifc-lite/commit/4c5d2f2f3ed82b5bc31ac3962e24774eaf78ea37) Thanks [@louistrue](https://github.com/louistrue)! - Remove double type casts in profile section reading and IDS Studio sidecar parsing without changing runtime behaviour or public APIs.
- Updated dependencies [[`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`af03f23`](https://github.com/LTplus-AG/ifc-lite/commit/af03f239adcbb28ca86c7f7ad0122a0e76297b24), [`659f88e`](https://github.com/LTplus-AG/ifc-lite/commit/659f88edf4078a1004b96ba9b87a070efb24c5bd), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/data@7.6.0
  - @ifc-lite/ids@5.1.2

## 0.4.7

### Patch Changes

- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3)]:
  - @ifc-lite/data@7.5.1
  - @ifc-lite/ids@5.1.1

## 0.4.6

### Patch Changes

- [#15288](https://github.com/LTplus-AG/ifc-lite/pull/15288) [`147b7b1`](https://github.com/LTplus-AG/ifc-lite/commit/147b7b1bc0a2dbf1b5bbc912f8e14bb78d4a583b) Thanks [@louistrue](https://github.com/louistrue)! - Checking large IDS specification packs with `ifc-lite ids lint` or the IDS editor is much faster, with identical findings, quick fixes, and ordering. Edits and quick-fix checks that leave node structure unchanged no longer rescan every specification in the document, suggestion ranking reuses prepared schema names and skips pairs that cannot meet the score threshold, and overlapping-specification checks group specifications by applicability and required subject instead of comparing every pair.
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`7c36e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7c36e6b62b8364b529535c97a406f7e4b176a5fb), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0
  - @ifc-lite/ids@5.1.0

## 0.4.5

### Patch Changes

- Updated dependencies [[`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de)]:
  - @ifc-lite/data@7.4.2
  - @ifc-lite/ids@5.0.3

## 0.4.4

### Patch Changes

- [#14510](https://github.com/LTplus-AG/ifc-lite/pull/14510) [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c) Thanks [@louistrue](https://github.com/louistrue)! - Remove double type casts, most of them in favour of the checks that already run. No behaviour change.
- Updated dependencies [[`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20)]:
  - @ifc-lite/data@7.4.1
  - @ifc-lite/ids@5.0.2

## 0.4.3

### Patch Changes

- [#14435](https://github.com/LTplus-AG/ifc-lite/pull/14435) [`8118776`](https://github.com/LTplus-AG/ifc-lite/commit/81187764515bca89ab16a60282dc583a6fe0754b) Thanks [@louistrue](https://github.com/louistrue)! - `parseStudioDocument` and `fromPersisted` now refuse malformed node indexes, unknown facet types and invalid undo entries with an error that names the problem. Some of these used to throw a raw `TypeError`, and `fromPersisted` accepted others. `attachSidecar` now logs the error when a sidecar snapshot cannot be matched and the document gets fresh node ids.
- Updated dependencies [[`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82)]:
  - @ifc-lite/data@7.4.0
  - @ifc-lite/ids@5.0.1

## 0.4.2

### Patch Changes

- Updated dependencies [[`2b83102`](https://github.com/LTplus-AG/ifc-lite/commit/2b83102f4c0e3f4b962526581d5b7c33b083c8ff), [`f5a8117`](https://github.com/LTplus-AG/ifc-lite/commit/f5a8117160f591ac054bbfb74fd0ef85a31b92bc), [`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1)]:
  - @ifc-lite/ids@5.0.0
  - @ifc-lite/data@7.3.1

## 0.4.1

### Patch Changes

- Updated dependencies [[`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641), [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480)]:
  - @ifc-lite/ids@4.1.1
  - @ifc-lite/data@7.3.0

## 0.4.0

### Minor Changes

- [#13369](https://github.com/LTplus-AG/ifc-lite/pull/13369) [`98356b4`](https://github.com/LTplus-AG/ifc-lite/commit/98356b4e96b1dd8158b4113955a09dab1fc49613) Thanks [@louistrue](https://github.com/louistrue)! - IDS Studio opens IDS-Light files (`.yaml`, `.yml`, `.json`) as a new document, listing what the import changed or left out as notes; when the clipboard is unavailable or refused, Copy notes saves them as a text file. `importIdsLight` does the same in code. Each imported specification records its source file in the sidecar's provenance, so an `.idsz` bundle keeps it; new sidecar ops `meta.provenance.add` and `meta.provenance.remove` write it and undo exactly. A partOf facet can now name no relation (any relation counts), and the Studio relation picker offers it. An import over 1 MB, 2,000 facets or 20,000 values is refused, and so is IDS-Light whose aliases expand past 50,000 rules, facets and values; a requirement the IDS audit refuses for its cardinality is left out with a note, an allowed value its XSD base does not hold (`0000-01-01` under `xs:date`) is dropped with a note, a requirement whose datatype was written is left out with a note when none of its values fit, and a prohibited one or a boolean attribute when any does not; otherwise values that miss a type guessed from the name are dropped and the check kept. A specification whose applicability value cannot be written, or with no requirement left, is left out. The gate checks date, dateTime and time literals on the calendar. An IDS date must now be a real day; its year may be signed or longer than four digits (`-0001`, `10000`) but not zero (`2025-02-31` and `0000-01-01` are refused, as libxml2 refuses them), and such a year orders correctly against a date bound (past eight digits, dates in the same or adjacent years order by date and time, and years further apart by year). `writeIdsXml` refuses a lone surrogate, which has no UTF-8 form. `@ifc-lite/ids` exports `isValidXsdDateTimeLiteral`, `isValidLexicalForXsType`, `auditRequirementCardinality` and `notXmlChar`. An imported literal under a typed base is written trimmed, and checked as the IDS audit checks it (a bare `INF` is dropped, and the gate now refuses it under xs:double too).

- [#13544](https://github.com/LTplus-AG/ifc-lite/pull/13544) [`3ddc22d`](https://github.com/LTplus-AG/ifc-lite/commit/3ddc22dddbe4b91d64ff2e57ca8b0d41d8d20c3b) Thanks [@louistrue](https://github.com/louistrue)! - IDS Studio opens requirement sheets (`.xlsx` first worksheet, `.csv`) as a new document. `importSheet` reads columns by their headers, finds the header row below a title or legend, and infers each requirement's value from its rows; what it could not read is listed as notes. A sheet follows the IDS-Light import rules: a requirement the IDS audit refuses (an optional property with no data type) is left out with a note, a prohibited property gets no data type, a requirement is left out when dropping its value would change what it asks (a prohibited one, or a value its written data type rejects), a cell XML cannot carry is refused with its row and column, and a file over 1 MB is refused before it is read. Values are read under their data type's XSD base, as the IDS audit reads them, and written with that base (`1` to `5` under `Integer` is an xs:integer range; `1.5` under it, or `0000-01-01` under `IfcDate`, leaves the requirement out). A data type cell that names no IFC type (`xs:string`, `m²`) is ignored with a note. Prohibited rows of a requirement stay apart from its allowed rows, so a prohibited value is never merged into an allowed list; required and optional rows merge as required, with a note; a blank cardinality takes the one another row of the requirement states. A classification needs a system, a URI must parse, and a sheet or file name XML cannot carry is not used as the title. Boolean values read as IDS-Light reads them (`TRUE` and `1` are `true`). A value cell of `-`, `...`, `n/a`, `tbd` or `tbc` is no value, and a note says so (`NA` and `?` may be codes, so they stay values). Requirements whose names differ only in case stay separate, as IDS matches names by case. Rows sharing a specification name over different entities make one specification per entity, all with that name's description and IFC version, and a note says so. A blank or unrecognised IFC version, or a blank description, takes the value a later row gives. `@ifc-lite/ids` exports `ifcMeasureToXsdTypes`. In the viewer an `.xlsx` is checked and rebuilt before exceljs reads it; a chart sheet ahead of the first worksheet is skipped. A file past the size and count limits listed in the [IDS guide](https://ifclite.dev/docs/guide/ids/), or with ambiguous zip part names, is refused. Cells are read from their values (a formula's result, a hyperlink's text, an error as no value). A CSV's delimiter is the one whose header row names the most columns.

### Patch Changes

- [#13557](https://github.com/LTplus-AG/ifc-lite/pull/13557) [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.
- Updated dependencies [[`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`2e626dd`](https://github.com/LTplus-AG/ifc-lite/commit/2e626ddaf3c8eecf72e39943fa7da7fb41099927), [`98356b4`](https://github.com/LTplus-AG/ifc-lite/commit/98356b4e96b1dd8158b4113955a09dab1fc49613), [`3ddc22d`](https://github.com/LTplus-AG/ifc-lite/commit/3ddc22dddbe4b91d64ff2e57ca8b0d41d8d20c3b), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`ae6d0a4`](https://github.com/LTplus-AG/ifc-lite/commit/ae6d0a4bfbad243141ac6995c90a82ab90cfc6de), [`96b2db5`](https://github.com/LTplus-AG/ifc-lite/commit/96b2db5f61972f322d3064354de9a0db4c67f6c3), [`4e24376`](https://github.com/LTplus-AG/ifc-lite/commit/4e24376d3fc68d44bedb44c7487156467e2b6241), [`63c6987`](https://github.com/LTplus-AG/ifc-lite/commit/63c6987cd1465f3e4a54adb672a6d5084510bbeb), [`80dde27`](https://github.com/LTplus-AG/ifc-lite/commit/80dde2722663041473b7fa08deac023f8c575f33), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c)]:
  - @ifc-lite/ids@4.1.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/regex-guard@0.3.1

## 0.3.18

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@4.0.10

## 0.3.17

### Patch Changes

- Updated dependencies [[`bf4887c`](https://github.com/LTplus-AG/ifc-lite/commit/bf4887ccd151213a9e6d08e24f3a6fb3fde71dc7)]:
  - @ifc-lite/ids@4.0.9

## 0.3.16

### Patch Changes

- Updated dependencies [[`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102)]:
  - @ifc-lite/ids@4.0.8

## 0.3.15

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@4.0.7

## 0.3.14

### Patch Changes

- Updated dependencies [[`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1)]:
  - @ifc-lite/data@7.2.0
  - @ifc-lite/ids@4.0.6

## 0.3.13

### Patch Changes

- Updated dependencies [[`de44ef4`](https://github.com/LTplus-AG/ifc-lite/commit/de44ef4ee5e9aaee8452261029452bbd7e5217c8), [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242)]:
  - @ifc-lite/ids@4.0.5

## 0.3.12

### Patch Changes

- Updated dependencies [[`136e57c`](https://github.com/LTplus-AG/ifc-lite/commit/136e57c5344406699a0ae715cf34ecf1b85c4c37), [`475783a`](https://github.com/LTplus-AG/ifc-lite/commit/475783a7941d4cf0b656214c8d702565e5de1b9d)]:
  - @ifc-lite/ids@4.0.4

## 0.3.11

### Patch Changes

- [#11229](https://github.com/LTplus-AG/ifc-lite/pull/11229) [`8121dc1`](https://github.com/LTplus-AG/ifc-lite/commit/8121dc1f7a72090ac32f03f02cbf1e7643381007) Thanks [@louistrue](https://github.com/louistrue)! - Match IDS entity-name patterns and enumerations case-sensitively against uppercase IFC class names. This applies to entity facets, their IFC2X3 occurrence/type aliases, and the entity within a partOf facet. ([#10544](https://github.com/LTplus-AG/ifc-lite/issues/10544))
- Updated dependencies [[`8121dc1`](https://github.com/LTplus-AG/ifc-lite/commit/8121dc1f7a72090ac32f03f02cbf1e7643381007)]:
  - @ifc-lite/ids@4.0.3

## 0.3.10

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@4.0.2

## 0.3.9

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@4.0.1

## 0.3.8

### Patch Changes

- [#11812](https://github.com/LTplus-AG/ifc-lite/pull/11812) [`b8a0d0f`](https://github.com/LTplus-AG/ifc-lite/commit/b8a0d0f47c152ed38d057d304afef94ddd43c24f) Thanks [@louistrue](https://github.com/louistrue)! - The IDSL-SPEC-006 lint rule's rationale no longer refers to an `IDSL-SPEC-004` rule that does not exist. It now says that no lint rule checks partially overlapping specifications.
- Updated dependencies [[`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16)]:
  - @ifc-lite/ids@4.0.0
  - @ifc-lite/data@7.1.0

## 0.3.7

### Patch Changes

- Updated dependencies [[`d5f096a`](https://github.com/LTplus-AG/ifc-lite/commit/d5f096a1bb97139e68fd9a35a9cc2f8d92c8e165), [`b899ebb`](https://github.com/LTplus-AG/ifc-lite/commit/b899ebbcd2e5d8f4a048bcb129448ba1ecd06c7e)]:
  - @ifc-lite/ids@3.5.2

## 0.3.6

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@3.5.1

## 0.3.5

### Patch Changes

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - The IDS gate builds its defined-type name set on first use from `getIfcDataTypes()`, instead of from `IFC_DATA_TYPES` when the module loads. Same set.

- [#9663](https://github.com/LTplus-AG/ifc-lite/pull/9663) [`23f2f05`](https://github.com/LTplus-AG/ifc-lite/commit/23f2f0562aa2c60d7114769b39431d73d5661f02) Thanks [@louistrue](https://github.com/louistrue)! - IDS Studio: picking a property's data type after entering its value now saves the value with the data type's XSD base. A list of 1 to 5 typed before choosing IFCINTEGER was saved as `xs:restriction base="xs:string"`; it is now `xs:integer`. Some values keep their old base, for example text under an integer type or a pattern. A list like this already saved as `xs:string` under IFCINTEGER shows the IDSL-VAL-002 warning, and its quick fix sets `xs:integer`. `@ifc-lite/ids-authoring` exports the check as `rebaseRestriction`.
- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`3a08e6c`](https://github.com/LTplus-AG/ifc-lite/commit/3a08e6c2ee182a6e45741e7d1773a2e4bdc5b986)]:
  - @ifc-lite/data@7.0.0
  - @ifc-lite/ids@3.5.0

## 0.3.4

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@3.4.4

## 0.3.3

### Patch Changes

- Updated dependencies [[`2986934`](https://github.com/LTplus-AG/ifc-lite/commit/298693424041c38f0a44433e770e0b3e75b101ec)]:
  - @ifc-lite/ids@3.4.3

## 0.3.2

### Patch Changes

- Updated dependencies [[`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0)]:
  - @ifc-lite/data@6.4.0
  - @ifc-lite/ids@3.4.2

## 0.3.1

### Patch Changes

- Updated dependencies [[`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46)]:
  - @ifc-lite/data@6.3.1
  - @ifc-lite/ids@3.4.1

## 0.3.0

### Minor Changes

- [#7978](https://github.com/LTplus-AG/ifc-lite/pull/7978) [`3addab1`](https://github.com/LTplus-AG/ifc-lite/commit/3addab1d31256dc592845f028a11269a8cca39b4) Thanks [@andhxl](https://github.com/andhxl)! - Add Russian (`ru`) translations for IDS validation messages and the IDS Authoring changelog. The Viewer uses its selected language for IDS checks and authoring, including checks run from Flow.

### Patch Changes

- Updated dependencies [[`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`3addab1`](https://github.com/LTplus-AG/ifc-lite/commit/3addab1d31256dc592845f028a11269a8cca39b4), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7)]:
  - @ifc-lite/data@6.3.0
  - @ifc-lite/ids@3.4.0

## 0.2.6

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@3.3.6

## 0.2.5

### Patch Changes

- Updated dependencies [[`d0959ba`](https://github.com/LTplus-AG/ifc-lite/commit/d0959ba302c25300065b40c49d54c2bd9059be56), [`ed3ac24`](https://github.com/LTplus-AG/ifc-lite/commit/ed3ac2488cce5cc1b0fd6f5d24bbed54e3db653c)]:
  - @ifc-lite/ids@3.3.5

## 0.2.4

### Patch Changes

- Updated dependencies [[`4a5e545`](https://github.com/LTplus-AG/ifc-lite/commit/4a5e545761859432c7dcbfa31df7f499ed1673ec)]:
  - @ifc-lite/ids@3.3.4

## 0.2.3

### Patch Changes

- Updated dependencies [[`eb1a1ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb1a1ce20f80c0b5a71fc73f4e4d25043997db6d)]:
  - @ifc-lite/ids@3.3.3

## 0.2.2

### Patch Changes

- Updated dependencies [[`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711), [`f221e64`](https://github.com/LTplus-AG/ifc-lite/commit/f221e64e0bc1829ccf5271b3fd1deb877d9cc2d3)]:
  - @ifc-lite/ids@3.3.2

## 0.2.1

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/ids@3.3.1

## 0.2.0

### Minor Changes

- [#7147](https://github.com/LTplus-AG/ifc-lite/pull/7147) [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d) Thanks [@louistrue](https://github.com/louistrue)! - bSDD for IDS authoring: a `BsddSource` port with an HTTP client for the public bSDD API (`createHttpBsddSource`), a framework-free picker view model (filters, debounced search, class cards), the `bulk.fromBsddClass` compound op (class → classification and/or entity facets and property requirements) with the bSDD property → requirement mapping table (`mapBsddProperty`), a dictionary → IDS generator with inheritance, scope options and a dry-run preview, URI health (`checkUriHealth`, a 24 h cache, rate-limited) feeding the new lint rules IDSL-BSDD-001…003 and the gate rule GATE-BSDD-001, and an offline cache (`createCachedBsddSource`, IndexedDB store). New primitive op `facet.setUri`; facet drafts carry `uri`; new gate codes GATE-STR-009 and GATE-VAL-009. `GateResult.ok` is true when only non-blocking (`severity: 'warning'`) issues remain.

- [#7151](https://github.com/LTplus-AG/ifc-lite/pull/7151) [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a) Thanks [@louistrue](https://github.com/louistrue)! - Comment threads in the sidecar: new ops `meta.comment.add`, `meta.comment.reply`, `meta.comment.resolve`, `meta.comment.removeThread` and their inverses `meta.comment.removeReply` / `meta.comment.restoreThread` (sidecar only, undoable, gate-checked). Threads outlive the node they are anchored on. `commentThreads` / `extractMentions` form the view model (anchors, orphan flag, participants, `@name` mentions, unresolved badges). `mergeDocuments` merges comment threads additively.

- [#7168](https://github.com/LTplus-AG/ifc-lite/pull/7168) [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc) Thanks [@louistrue](https://github.com/louistrue)! - New `@ifc-lite/ids-authoring` package: the headless IDS authoring core. It covers `StudioDocument`, which gives every IDS node a stable UUID, and the typed operation vocabulary v1. Ops are validated at runtime and exported as JSON Schema for AI tools. A pure reducer with exact inverses applies them, including compound bulk ops. The grounding gate checks entity, predefined type, attribute, property set, property, enumeration and data type names against the per-version IFC schema tables and returns ranked candidates. The package also provides history, transactions and a persistence adapter interface, the `studio.json` sidecar and `.idsz` bundles, re-identification of externally edited IDS, and plain-language facet descriptions.

- [#7151](https://github.com/LTplus-AG/ifc-lite/pull/7151) [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a) Thanks [@louistrue](https://github.com/louistrue)! - Semantic diff for IDS documents: `diffDocuments(a, b)` pairs specifications and facets with the matcher shared with re-identification (node id within one Studio document; identifier, name and signature, then similarity otherwise) and reports added, removed, moved and changed nodes field by field. `changelog` / `changelogMarkdown` render one plain-language sentence per change in English, German, French or Italian, including bSDD `uri` changes on requirement facets (`facet.uriChanged`). `diffToOps` turns a diff into the primitive ops that rebuild the second document from the first.

- [#7144](https://github.com/LTplus-AG/ifc-lite/pull/7144) [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f) Thanks [@louistrue](https://github.com/louistrue)! - IDS lint engine: `createLinter` / `lintDocument` run a registry of rules over a `StudioDocument` and return `Diagnostic[]` with stable `IDSL-<AREA>-<nnn>` codes, a rationale and a per-rule docs URL. Spec-scoped findings are cached and re-run only for specifications that changed. Suppressions in `meta.suppressions` (with a reason) silence a rule on a node and everything below it. Quick fixes are op batches that pass the grounding gate (`checkQuickFix`); nothing is applied automatically.

- [#7151](https://github.com/LTplus-AG/ifc-lite/pull/7151) [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a) Thanks [@louistrue](https://github.com/louistrue)! - Three-way merge: `mergeDocuments(base, ours, theirs)` / `mergeOps` merge two revisions of a Studio document at the op level. One-sided changes merge automatically; overlapping field changes and delete-versus-edit become conflicts that keep the base until a side is chosen (`resolutions`). Order is settled per list with last-writer-wins and a diagnostic. The merged ops can be re-checked by the grounding gate. Comment threads merge additively; lint suppressions and test cases merge per record, the side that changed a record winning. `conflictView` / `resolveConflict` form the framework-free view model for a conflict UI.

- [#7151](https://github.com/LTplus-AG/ifc-lite/pull/7151) [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a) Thanks [@louistrue](https://github.com/louistrue)! - Revisions with sign-off and a hash chain: `createRevisionLog`, `commitRevision`, `signOff`, `checkoutRevision` and `verifyRevisionLog`. Each revision's SHA-256 hash covers its record and its parent's hash; the content hash covers the normative content; sign-offs are chained too, so any edit of a stored log is reported. Released revisions are read-only (later edits start a draft). `revisionTimeline` is the view model for a revision list.

- [#7168](https://github.com/LTplus-AG/ifc-lite/pull/7168) [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc) Thanks [@louistrue](https://github.com/louistrue)! - `studio.json` now embeds a versioned content snapshot (`snapshot: { version: 1, ids }`), so a standalone `.idsz` bundle whose XML was edited elsewhere is re-identified without the previous document. `attachSidecar` reports `basis: 'snapshot'` or `basis: 'previous'` on a re-identified result. Sidecars without a snapshot still load, and `createSidecar(doc, xml, { snapshot: false })` leaves it out. New exports: `SIDECAR_SNAPSHOT_VERSION`, `SidecarSnapshot` and `CreateSidecarOptions`.

- [#7144](https://github.com/LTplus-AG/ifc-lite/pull/7144) [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f) Thanks [@louistrue](https://github.com/louistrue)! - Lint suppressions can now be written through ops: `meta.suppress { nodeId, suppression, index? }` and `meta.unsuppress { nodeId, rule }` write the `meta.suppressions` entries the linter reads, and both undo exactly. The gate refuses an unknown node, a rule that is not a lint code or wildcard (`GATE-SUP-001`) and a blank reason (`GATE-SUP-002`). Removing a suppression that is not there is `GATE-SUP-003`. `IDSL-ENT-003` and `IDSL-SPEC-008` are now opt-in (`LintRuleMeta.optIn`): they are off by default and run when the linter config gives them a severity or names them in `rules`.

- [#7151](https://github.com/LTplus-AG/ifc-lite/pull/7151) [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a) Thanks [@louistrue](https://github.com/louistrue)! - IDS test suites: `StudioMeta.tests` is now typed (`TestSuite`, `TestCase`, `TestFixture`, `FixtureRecipe`) and changes through new ops `meta.test.add`, `meta.test.remove`, `meta.test.setExpectation` (inverse `meta.test.restore`). `runTestSuites(doc, evaluate)` runs the cases headlessly with a host-supplied evaluator and compares each outcome with its expectation (including the exact requirements that must fail); `outcomeFromSpecResult` maps a `validateIDS` result, `junitXml` writes JUnit XML for CI and `testSuitesView` is the view model for a test panel.

- [#7148](https://github.com/LTplus-AG/ifc-lite/pull/7148) [`42f66fb`](https://github.com/LTplus-AG/ifc-lite/commit/42f66fb3a0b10786445ab1714c0b2a2d9ea3f20a) Thanks [@louistrue](https://github.com/louistrue)! - Export `validateJson` and the `JsonSchema` type: the JSON Schema interpreter the op contract is validated with, so tool registries built on the op schema validate their own inputs with the same code.

- [#7152](https://github.com/LTplus-AG/ifc-lite/pull/7152) [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite ids` gains three IDS authoring subcommands that need no model: `ids audit <rules.ids>` (IDS 1.0 conformance audit), `ids lint <rules.ids>` (the 43-rule IDSL catalogue, with `--rules`, `--severity CODE=level` and `--fail-on`) and `ids fmt <rules.ids>` (canonical formatting with `--check` and `--write`). All take `--json` where it applies and share one exit-code contract: 0 clean, 1 findings, 2 usage error, unreadable input, or a file the IDS writer refuses. `fmt` writes with the full `@ifc-lite/ids` writer, re-reads what it writes, and refuses instead of dropping content.
  
  `@ifc-lite/ids-authoring` adds the headless helpers behind them: `readStudioDocument` / `studioDocumentFromIds` (node ids derived from the content, so the same XML always gets the same ids), `parseStudioDocument` (validates a document that crossed a process boundary), `writeStudioDocument` / `writeIdsChecked` / `formatIds` (write through an injected `IdsWriter` and prove the XML reads back with every value) and `nodePath` (a node's XML path, e.g. `specifications[0].requirements[1].baseName`).

- [#7152](https://github.com/LTplus-AG/ifc-lite/pull/7152) [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite ids diff <before.ids> <after.ids> [--json|--md]` compares two IDS revisions semantically and exits 1 when they differ. Specifications and facets are paired by the re-identification cascade (identifier, then name and applicability, then similarity), so a rename or an edited requirement reads as one change. `ifc-lite ids explain <rules.ids> [--lang en|de|fr] [--md]` prints every specification in plain language.
  
  `@ifc-lite/ids-authoring` exports the diff behind it as `diffIds(before, after)`, returning `IdsDiffEntry[]` (added / removed / changed, with the XML path, before and after values and one plain-language line).

- [#7152](https://github.com/LTplus-AG/ifc-lite/pull/7152) [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502) Thanks [@louistrue](https://github.com/louistrue)! - The MCP server gains eight IDS authoring tools that need no model: `ids_audit`, `ids_lint`, `ids_read`, `ids_apply_ops`, `ids_write`, `ids_schema_search`, `ids_schema_entity` and `ids_schema_pset`. Documents travel between calls as Studio JSON with content-derived node ids. `ids_apply_ops` is the only tool that changes a document: every op is validated against the op JSON Schema (which is part of the tool's input schema) and the batch passes the grounding gate first. A batch with a name the IFC schema tables do not have is refused as a whole, and the result carries each problem's gate code, path and ranked candidates. `ids_write` re-reads and audits what it writes and refuses a document with audit errors.
  
  `@ifc-lite/ids-authoring` exports the pieces behind them: `applyOpsGated(doc, ops, ctx)` (validate, gate, apply; never applies part of a batch) and the schema lookups `searchSchema`, `describeEntity` and `describePset`.

### Patch Changes

- [#7168](https://github.com/LTplus-AG/ifc-lite/pull/7168) [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc) Thanks [@louistrue](https://github.com/louistrue)! - Export the IFC2X3 occurrence/type mapping lookup from `@ifc-lite/ids` as `ifc2x3TypeMappingForAlias`. The `@ifc-lite/ids-authoring` grounding gate now uses it, so an IFC2X3 entity facet that names an IFC4 class such as `IfcAirTerminal` is accepted like the audit accepts it, and its predefined type is checked against the mapped type object (`IfcAirTerminalType`).
- Updated dependencies [[`8b7e292`](https://github.com/LTplus-AG/ifc-lite/commit/8b7e29257c2ab04d7831751c2d998ad73f52b1a7), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`f95a559`](https://github.com/LTplus-AG/ifc-lite/commit/f95a559719c9131cc6ae69ee880b46caf585538f), [`fd30c8f`](https://github.com/LTplus-AG/ifc-lite/commit/fd30c8fac106ad06bae5869169377165ebfc8216), [`885055e`](https://github.com/LTplus-AG/ifc-lite/commit/885055e09aebde8bf62a6c0cf98e9efb85b6980f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`59b0c5c`](https://github.com/LTplus-AG/ifc-lite/commit/59b0c5c82c66878caed7dde3330f2e274bbf1811), [`693f991`](https://github.com/LTplus-AG/ifc-lite/commit/693f99104df0e7237531f986e1a3c5b015fe49d9), [`62f3961`](https://github.com/LTplus-AG/ifc-lite/commit/62f3961f6680361bf948a00748ce21b2dbef9cb6), [`25a8f4c`](https://github.com/LTplus-AG/ifc-lite/commit/25a8f4c7f4dd7633cf5b082ab77525c054022dcd), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`7870162`](https://github.com/LTplus-AG/ifc-lite/commit/78701623e2f44677a6cb9e3b40072f90a75c74ab), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321)]:
  - @ifc-lite/ids@3.3.0
  - @ifc-lite/data@6.2.0
