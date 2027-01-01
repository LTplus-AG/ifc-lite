# @ifc-lite/sandbox

## 4.5.2

### Patch Changes

- Updated dependencies [[`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/sdk@16.0.0

## 4.5.1

### Patch Changes

- Updated dependencies [[`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f)]:
  - @ifc-lite/sdk@15.0.0

## 4.5.0

### Minor Changes

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Expose project length, area and volume units via `bim.model.units(modelId?)` (returning `{ symbol, siScale }` or `{ unresolved: true }` per dimension). Resolve owning-project units in multi-project STEP files, mass and time units in single and federated models, and IFCX stated quantity units without a mutation view. Preserve `explicitUnit`, `explicitUnitSiScale` and `explicitUnitUnresolved` on quantities returned by `bim.query.quantities()`.
  
  When the project length unit changes during a session, CSV export recalculates the conversion for derived lengths using the new unit if it is readable. Derived areas and volumes become unresolved. Changing only the area or volume unit makes only the corresponding derived quantities unresolved.
  
  In a STEP file with multiple projects, a new element in the second project may use the first project's length unit. If the units differ, the exported length can be scaled incorrectly.
  
  Add optional host-side `targetUnits`, `quantityColumns` (`nameIncludes`, `maxColumns`, `includeOpeningDimensions`), and `onWarnings` on `ExportCsvOptions`, plus optional `QueryBackendMethods.entityUnits(ref)` for per-entity owning-project units (leaving existing `bim.export.csv()` callers byte-identical and falling back to `model.units(modelId)` when `entityUnits` is absent). Planned quantity columns scan all exported entities on the host without re-parsing header text, disambiguate colliding unit symbols by SI scale (such as `(ton, 907.18474 kg)`), keep readable zeros (`0`) and opening-only Door/Window `OverallWidth`/`OverallHeight` fallbacks, and report unreadable, mixed-unit, or `maxColumns`-truncated columns via `onWarnings` (and sandbox script logs).

### Patch Changes

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

- [#15692](https://github.com/LTplus-AG/ifc-lite/pull/15692) [`e52128a`](https://github.com/LTplus-AG/ifc-lite/commit/e52128a3d4ac309ae817cc5bf44f60a416342397) Thanks [@louistrue](https://github.com/louistrue)! - Marshal binary `Uint8Array` returns from `bim.export.ifc()` as genuine QuickJS `Uint8Array` instances matching the declared `string | Uint8Array` return type, and decode returned or logged `Uint8Array` values as byte lists. Viewer and sandbox scripts now receive a `Uint8Array` rather than a plain `Array` (`Array.isArray` is `false`; use `Array.from(content, ...)` before mapping bytes to text).
- Updated dependencies [[`43d3a40`](https://github.com/LTplus-AG/ifc-lite/commit/43d3a402cc5fcbede5732738221a7234c5a180a1), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928), [`957453a`](https://github.com/LTplus-AG/ifc-lite/commit/957453a1779d2bc1db82e68cc3f283a79943fd44), [`231419c`](https://github.com/LTplus-AG/ifc-lite/commit/231419c929e23abc12f7dcaa51d9ececb46e8e7e), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4abf916`](https://github.com/LTplus-AG/ifc-lite/commit/4abf91627896de0b0d1c6cf21743f6e12a856fcf), [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc), [`df24f99`](https://github.com/LTplus-AG/ifc-lite/commit/df24f997e1c722a090b1f3b6a4bb5b8bd2d10844), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`1d445ec`](https://github.com/LTplus-AG/ifc-lite/commit/1d445ec839dde1f61bae67ffd69bd0c6d3e71069), [`ce8f7a2`](https://github.com/LTplus-AG/ifc-lite/commit/ce8f7a2bdd938d404e5b516935cd7eeeb3cdacfe), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440)]:
  - @ifc-lite/sdk@14.0.0
  - @ifc-lite/extensions@0.14.3

## 4.4.0

### Minor Changes

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps the unit of a value it writes again ([#14672](https://github.com/LTplus-AG/ifc-lite/issues/14672)). In a metre project, 30 mm could be saved as `30.` without a unit and read as 30 m.
  
  - Editing one quantity no longer drops the units of the other quantities in its set. A copy or a split piece of an element with an edited set keeps its units too.
  - A unit named in `setProperty`, `setQuantity` or a new set is written, by symbol (`mm`), by name (`MILLIMETRE`) or by its record in the file (`#` and the record number). A unit of the file with that kind and size is reused, otherwise one is added.
  - Quantities of a type object follow the same rules. Before, the export stopped when it could not resolve a unit in such a set. Now such a unit is left out with a warning, so check `stats.warnings` if you relied on the error. One case, in the export guide, still stops it.
  - A value still loses a unit that is unknown, ambiguous, deleted or of another kind, and a quantity its unit when it changes its kind, but the export now says so.
  
  The warnings are in `stats.warnings`, alone in the new `stats.unitWarnings`, and in the warnings of a merged export. `bim.export.ifc()` in `@ifc-lite/sdk` hands them to `onWarnings` too. A sandboxed script finds every export warning in its log, and its host can receive them through the new `onExportWarnings` option of `createSandbox`. The MCP tools that write a file return them as `warnings`. The viewer shows them after an export.
  
  `@ifc-lite/parser` adds `standardUnit`, `readFileUnits`, `findFileUnit` and `unitNameStatesScale`. `extractTypeEntityOwnQuantities` with a view no longer throws for a unit it cannot read; that quantity has `explicitUnitUnresolved`, as in the other readers.

### Patch Changes

- Updated dependencies [[`eb600ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb600ceb1e40fc90aaf8820c160ac1c99dc91066), [`f68601b`](https://github.com/LTplus-AG/ifc-lite/commit/f68601b313734f448a5893c2b06c5a43a44c997a), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`7eac730`](https://github.com/LTplus-AG/ifc-lite/commit/7eac73074eff025c2c90b1cc073f2afde64341bf), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b196318`](https://github.com/LTplus-AG/ifc-lite/commit/b196318f4eefde227a0ce38dbd4be42fb9a5049f), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`fac36fe`](https://github.com/LTplus-AG/ifc-lite/commit/fac36fe8cccce6c77f1dcddf477e197014d97996), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`48ca409`](https://github.com/LTplus-AG/ifc-lite/commit/48ca4095f4708bd3c4e5c1417140e2b8a30c42fa), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852)]:
  - @ifc-lite/sdk@13.2.0
  - @ifc-lite/extensions@0.14.2

## 4.3.0

### Minor Changes

- [#14370](https://github.com/LTplus-AG/ifc-lite/pull/14370) [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82) Thanks [@louistrue](https://github.com/louistrue)! - CLI users should pass a supported target to `convert --schema`. For `export --format ifc`, `export --format step`, and `merge`, omit `--schema` to use the default. All four commands exit with status 1 before writing output if the explicit schema is blank or unrecognized.
  
  For SDK and export package callers, omit `schema` when you do not need a specific target. Validate explicit targets with `validateStepTargetSchema` from `@ifc-lite/data` and handle errors before starting an export.
  
  For WASM callers, omit a target by passing the empty string to `exportStep` or `exportMerged`. Handle exceptions for unsupported nonempty targets, including whitespace-only strings.
  
  Accept revision identifiers in typed export options. Native IFCX conversion honors requested IFC4 revisions and supports a validated `nativeSchema` fallback for mixed inputs.
  
  Fail closed on unsupported explicit STEP export target schemas before producing any output across both Rust/WASM and TypeScript surfaces:
  
  - `@ifc-lite/data`: export `validateStepTargetSchema` (the TypeScript twin of Rust `file_schema::validate_target_schema` backed by `SchemaFamily::of_file_schema`) and make `fileSchemaIdentifier` ASCII-case-insensitive on `IFC4X3`.
  - `@ifc-lite/wasm` & Rust `ifc-lite-export`: validate explicit target schemas before allocating buffers or writing bytes across `exportStep` / `exportMerged` and all `export_step*`, `export_step_with_log*`, `export_step_json`, and `export_merged*` entry points.
  - `@ifc-lite/export`, `@ifc-lite/sdk`, `@ifc-lite/cli`: enforce the same runtime validation on `StepExporter` (`export`, `exportAsync`, `exportPropertiesOnly`), `exportToStep`, `MergedExporter` (`export`, `exportAsync`, `exportBlobAsync`), `exportIfcxToStep`, `bim.export.ifc` (headless and viewer backends), and CLI `export --format ifc|step --schema`, `convert --schema`, and `merge --schema`.
  
  Passing an unrecognized or blank explicit target schema now throws before producing output instead of falling back to `IFC4` (or silently ignoring the target). Implicit re-exports (`undefined` / `None` / `""` on the WASM ABI) continue to preserve the exact source `FILE_SCHEMA`, and supported families, standard `_ADD`/`_TC`/`_RC` revisions (including `IFC4X3_ADD2`), `IFC5`, and IFC 4.4 draft round-trip contracts are preserved.

### Patch Changes

- Updated dependencies [[`af7b38c`](https://github.com/LTplus-AG/ifc-lite/commit/af7b38cde93fc52de17ffcaabfb4bb1152c85e2b), [`5337a03`](https://github.com/LTplus-AG/ifc-lite/commit/5337a031e5482b72424e042a1232401fca32f160), [`0b69a20`](https://github.com/LTplus-AG/ifc-lite/commit/0b69a2023495981499b874a19c8129bfaf782108), [`dd9b2e0`](https://github.com/LTplus-AG/ifc-lite/commit/dd9b2e0e075e2b6c203477d274c4adaa1cd18d29), [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373), [`a73b8d0`](https://github.com/LTplus-AG/ifc-lite/commit/a73b8d0dce4640692d8ec2751c86dd0461d766ab), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82)]:
  - @ifc-lite/a2ui@0.4.0
  - @ifc-lite/sdk@13.0.0

## 4.2.0

### Minor Changes

- [#12932](https://github.com/LTplus-AG/ifc-lite/pull/12932) [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded, fuel-metered, memory-capped RDF/SPARQL/SHACL rule evaluation for extensions (`semantic.evaluate` capability, `bim.semantic.evaluate()` sandbox bridge, `@ifc-lite/wasm/semantic` metered Oxigraph WebAssembly payload, bounded SHACL-to-SPARQL compiler and runner in `@ifc-lite/semantic`, and a disposable Web Worker runner in `@ifc-lite/viewer`).

### Patch Changes

- [#13231](https://github.com/LTplus-AG/ifc-lite/pull/13231) [`eb1485a`](https://github.com/LTplus-AG/ifc-lite/commit/eb1485a01f3a50116f3a3710d5d80dbe344bc89f) Thanks [@louistrue](https://github.com/louistrue)! - Replace untyped `any` parameters and `as unknown as` casts in sandbox bridge translators (`bridge-create`, `bridge-schedule`, `bridge-structural`) with structural input types and `Reflect`-based dispatch, and remove an unused `EntityRef` import in `bridge-query`.

- [#13437](https://github.com/LTplus-AG/ifc-lite/pull/13437) [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13503](https://github.com/LTplus-AG/ifc-lite/pull/13503) [`129a296`](https://github.com/LTplus-AG/ifc-lite/commit/129a296fb19fc5aa707f9611a71bbe177876f248) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `bridge-create.ts` and `bridge-query.ts` below the 400-line module budget and remove `as unknown as` casts across sandbox bridge helpers with no public API or behavior change.

- [#13590](https://github.com/LTplus-AG/ifc-lite/pull/13590) [`e9b889a`](https://github.com/LTplus-AG/ifc-lite/commit/e9b889a5e861d06418a4ec406f12a53168848273) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `sandbox.ts` below the 400-line ceiling by extracting error classes and constants into `sandbox-errors.ts` and evaluation/handle cleanup helpers into `sandbox-eval.ts`, while keeping all `@ifc-lite/sandbox` exports unchanged.
- Updated dependencies [[`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`6b45973`](https://github.com/LTplus-AG/ifc-lite/commit/6b45973e9cd74bfc4ed77430ef04cd966bd9fde5), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`faf9c47`](https://github.com/LTplus-AG/ifc-lite/commit/faf9c477d435685bb12c06e6cb83bf0cdbd520d6), [`9eb8a85`](https://github.com/LTplus-AG/ifc-lite/commit/9eb8a850a76cd4971ec2e207693941abaa61934d), [`6c4592c`](https://github.com/LTplus-AG/ifc-lite/commit/6c4592c09228bb4832037577b2704905a53a2b33), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb), [`d436691`](https://github.com/LTplus-AG/ifc-lite/commit/d436691397c5dd86fcd8bf0d820da07ab6fdfea1)]:
  - @ifc-lite/extensions@0.14.0
  - @ifc-lite/sdk@12.0.0

## 4.1.0

### Minor Changes

- [#12425](https://github.com/LTplus-AG/ifc-lite/pull/12425) [`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102) Thanks [@louistrue](https://github.com/louistrue)! - Let viewer extension commands with `model.read` validate IDS XML against the active IFC model. The sandbox returns the validation report with overall counts and failing entity details.

- [#12449](https://github.com/LTplus-AG/ifc-lite/pull/12449) [`2630abe`](https://github.com/LTplus-AG/ifc-lite/commit/2630abef38182a8589632956772926b6b84b8c5e) Thanks [@louistrue](https://github.com/louistrue)! - Expose read-only element bounds to viewer extension commands under the existing `model.read` grant. `bim.model.bounds` accepts a model-scoped entity reference and reports the placed world box in IFC Z-up metres.

### Patch Changes

- Updated dependencies [[`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102), [`2630abe`](https://github.com/LTplus-AG/ifc-lite/commit/2630abef38182a8589632956772926b6b84b8c5e), [`4eb903f`](https://github.com/LTplus-AG/ifc-lite/commit/4eb903f5b5ffe1652ead315b66e706f3f438543d), [`3c22a74`](https://github.com/LTplus-AG/ifc-lite/commit/3c22a746c353155c3b82bb3e62765941716f2d3c), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767), [`6a05149`](https://github.com/LTplus-AG/ifc-lite/commit/6a05149fb003b5aeafaef6817ac0cfb4ee2b07bb)]:
  - @ifc-lite/extensions@0.13.0
  - @ifc-lite/sdk@11.1.0

## 4.0.0

### Major Changes

- [#11775](https://github.com/LTplus-AG/ifc-lite/pull/11775) [`efcdab2`](https://github.com/LTplus-AG/ifc-lite/commit/efcdab2d8927c1e5804ee24fecc45356d66ef72e) Thanks [@louistrue](https://github.com/louistrue)! - Sandbox arguments, console values, and script results now have a maximum nesting depth of 64. This prevents guest values from exhausting the host stack during decoding. A script that previously transferred a deeper value now raises a script error at that boundary.
  
  When upgrading, flatten deep values or pass smaller subtrees in separate calls, log entries, or results. The root is depth zero. Use `limits.maxDumpDepth` to set a lower limit when creating a sandbox or calling `bim.sandbox.eval`.

### Minor Changes

- [#11617](https://github.com/LTplus-AG/ifc-lite/pull/11617) [`2e18fe1`](https://github.com/LTplus-AG/ifc-lite/commit/2e18fe1a48ee4b8833aee757736f5f32f402314d) Thanks [@louistrue](https://github.com/louistrue)! - `IfcCreator.addElement` and `addAxisElement` now write each product with its schema's full attribute list. A generic `IfcSpace` gets `LongName`, `CompositionType`, `PredefinedType` and `ElevationWithFlooring` instead of a 7-attribute record. The STEP keyword is always written upper case. Types the generic writers cannot place in a storey correctly are refused with an error instead of producing invalid relationships. That covers groups (`IfcZone`, `IfcSystem`, `IfcGroup`), which are not products, and spatial elements other than `IfcSpace` (`IfcSite`, `IfcBuilding`, `IfcBuildingStorey`, `IfcFacilityPart`, …). Abstract entities, feature elements (`IfcOpeningElement`), types the target schema does not define and `USERDEFINED` without an `ObjectType` are refused too, and every refusal throws before any record is written. The sandbox `bim.create.addElement`/`addAxisElement` pass these refusals through to scripts, and their descriptions say which types the writers accept.

### Patch Changes

- [#11638](https://github.com/LTplus-AG/ifc-lite/pull/11638) [`4db4f62`](https://github.com/LTplus-AG/ifc-lite/commit/4db4f6258bc22927a4d51bd4b787c459797859c0) Thanks [@louistrue](https://github.com/louistrue)! - Add `script_run` and `script_run_mutate`: run JavaScript against the `bim` SDK in the `@ifc-lite/sandbox` QuickJS sandbox, with `timeout_ms` and `memory_mb` limits. `script_run` has no `bim.mutate`, `bim.store`, `bim.export` or `bim.create`; `script_run_mutate` is hidden under `--read-only` and gets `bim.export` and `bim.create` only when the token also holds the `export` scope; both tools need `read`, and `script_run_mutate` also needs `mutate`. Script code runs synchronously on the server's event loop, so other requests wait while it runs; `timeout_ms` tops out at 30 s. Neither gets network, files or viewer access. Tools can now declare an `outputSchema`, advertised in `tools/list`; when that schema excludes errors, an error result carries its `{ code, message, details, hint }` envelope in the text block instead of `structuredContent`, so clients that validate it against the schema still see the error.
  
  Add an opt-in sandbox bridge mode for callers that pre-serialize dumped arguments. The MCP script tools use it to deliver the same JSON data checked inside the script realm.
- Updated dependencies [[`e3432ad`](https://github.com/LTplus-AG/ifc-lite/commit/e3432ade5063fd9c3d7e5579890b14f64fd8540e), [`efcdab2`](https://github.com/LTplus-AG/ifc-lite/commit/efcdab2d8927c1e5804ee24fecc45356d66ef72e), [`bd51038`](https://github.com/LTplus-AG/ifc-lite/commit/bd5103847a0fa5b2ae928ac4c34ce19a954c9c56), [`484fcab`](https://github.com/LTplus-AG/ifc-lite/commit/484fcab6ce70466ba0d1a5ddca38fb8485187785)]:
  - @ifc-lite/a2ui@0.3.0
  - @ifc-lite/sdk@11.0.0

## 3.1.0

### Minor Changes

- [#11344](https://github.com/LTplus-AG/ifc-lite/pull/11344) [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980) Thanks [@louistrue](https://github.com/louistrue)! - Add `bim.ui` to sandboxed scripts so they can present computed IFC data as A2UI v1.0 result surfaces. Sandbox and SDK callers receive the optional message batches in `ScriptResult.surfaces` and can disable the namespace with the `ui` permission.

### Patch Changes

- [#11332](https://github.com/LTplus-AG/ifc-lite/pull/11332) [`5027560`](https://github.com/LTplus-AG/ifc-lite/commit/50275600faef3de250131acb2741bd1707421807) Thanks [@louistrue](https://github.com/louistrue)! - The esbuild.wasm CDN fallback warning logs the resolver error's message instead of the raw error object.
- Updated dependencies [[`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980)]:
  - @ifc-lite/a2ui@0.2.0
  - @ifc-lite/sdk@10.2.0

## 3.0.0

### Major Changes

- [#9430](https://github.com/LTplus-AG/ifc-lite/pull/9430) [`d136dfb`](https://github.com/LTplus-AG/ifc-lite/commit/d136dfb006619f6c5ad0d0a04abef6bfba66e7ec) Thanks [@louistrue](https://github.com/louistrue)! - Include model-qualified matched objects in rule coverage so object quality gates count federated models without conflating equal GlobalIds.
  
  Keep clash findings for distinct objects whose exporter repeated a GlobalId, while preserving self-pair suppression for geometry parts sharing the same source object reference.
  
  Breaking change: clash IDs involving repeated GlobalIds now include entity references to distinguish those objects. Comparisons against runs saved with the previous IDs may report resolved and added findings; establish a new baseline after upgrading. Ordinary identifiers retain their previous IDs; reserved-prefix and whitespace-containing keys, model IDs and rule IDs are escaped to prevent collisions.
  
  Tag and escape ambiguous identities so literal keys cannot collide with reference-qualified keys. Repeated-key endpoints carry `keyAmbiguous`; review decisions and element-pair exclusions distinguish their entity references, and portable analysis runs preserve and validate that marker. Decisions for ambiguous objects require renewal if their references are renumbered. `clashElementIdentity` exposes the same decision key to integrations.
  
  The SDK review adapter uses these keys for finding lineages and revision comparison. SDK consumers must also establish a new clash baseline after upgrading; the SDK release is major for this behavior change.
  
  CLI JSON, MCP clash rows, and sandbox `bim.clash` results also expose the changed IDs. Their releases carry the same compatibility migration (major for sandbox; minor for the pre-1.0 CLI and MCP packages). Re-establish baselines and stored ID-based references after upgrading these integrations.
  
  The viewer also declares a major release: saved element-pair exclusions whose keys require escaping (reserved prefix or whitespace) must be renewed using the new identity encoding. Existing repeated-key exclusions likewise require renewed review to avoid transferring decisions between distinct objects.

### Minor Changes

- [#9409](https://github.com/LTplus-AG/ifc-lite/pull/9409) [`449a837`](https://github.com/LTplus-AG/ifc-lite/commit/449a837b9846c5a978493d6f6297955f59607236) Thanks [@louistrue](https://github.com/louistrue)! - Add planar mirror with hosted cuts and door handedness, classification creation and assignment, SDK store methods, and MCP tools.

- [#9356](https://github.com/LTplus-AG/ifc-lite/pull/9356) [`646946f`](https://github.com/LTplus-AG/ifc-lite/commit/646946f3c1594bf126c29ee2c59d24759304daf5) Thanks [@louistrue](https://github.com/louistrue)! - Roofs by footprint ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). `addRoofToStore` and `bim.store.addRoof` take `EdgeSlopes` (radians, one per footprint edge; 0 is a gable end) and `Overhang` (metres) on the rectangle and polygon forms. A hip, gable, mono-pitch, L-, T- or U-shaped roof is built from a weighted straight skeleton of the footprint: one `IfcRoof` with a plumb-cut solid per plane and its `HIP_ROOF`, `GABLE_ROOF`, `SHED_ROOF` or `FREEFORM` type. Each sloped edge is a pivot line at the base height. Footprints that are neither convex nor rectilinear are refused with a reason, as are slopes over 85° and overhangs that cross the eaves. The definition is recorded as `IfcLite_RoofFootprint`, and the planes report `Qto_RoofBaseQuantities`. New: `editFootprintRoofInStore` (`bim.store.editRoof`) changes one edge's slope, all slopes, the overhang or the thickness and rebuilds the planes as one atomic, undoable edit. The flat rectangle and polygon forms are unchanged.
  
  Angles are radians. Values above π/2 receive a degree-conversion hint; smaller numbers intended as degrees cannot be distinguished from radians.

- [#9121](https://github.com/LTplus-AG/ifc-lite/pull/9121) [`baf4bdd`](https://github.com/LTplus-AG/ifc-lite/commit/baf4bdd632727134c1b694bdee8f9e8d2e3b0d2f) Thanks [@louistrue](https://github.com/louistrue)! - Storey authoring from the CLI and scripts ([#9025](https://github.com/LTplus-AG/ifc-lite/issues/9025), follow-up to [#9013](https://github.com/LTplus-AG/ifc-lite/issues/9013)). `ifc-lite storey <file> list|add|rename|edit|delete` lists storeys, adds them with the neighbours' naming and spacing, re-levels them (`--elevation` or `--floor-height`), and deletes them (`--move-to` or `--delete-contents`), with `--dry-run` and `--json`. It runs the same `bim.store` path as the viewer and MCP, so geometry follows storeys and every refusal is reported before anything is written. `bim.store.suggestStorey` exposes the neighbour-based defaults, and MCP `storey_add` now uses it. Scripts in the viewer's sandbox get the storey methods, typed in the generated `bim` globals, and the assistant's store method list includes them.

### Patch Changes

- [#9406](https://github.com/LTplus-AG/ifc-lite/pull/9406) [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b) Thanks [@louistrue](https://github.com/louistrue)! - Join coincident wall-chain endpoints automatically, carry grid-bound products when their grid moves, and enable native edge alignment in the headless CLI.
  
  Keep implicit wall joins best-effort: refused joins leave the wall added and report notices on the returned SDK entity reference. Explicit joins still refuse atomically.
  
  Share finite schema-name snapshots while indexing wall endpoints and reading a wall, and reuse the creation anchor for implicit joins to reduce cold overhead when no walls join.
  
  Discover implicit wall joins through a session endpoint index rather than rereading every wall for each addition. Commit index additions with their owning SDK/viewer transaction and invalidate on other model edits.
  
  When sliding a joined wall, extend or trim neighbours on their existing axes instead of rotating them. Recompute end cuts against the moved face; refuse parallel, non-finite, collapsed or reversed intersections atomically with an explanatory error. Rotations retain their existing corner carry.
  
  Maintain wall endpoints during public raw creation so the first ordinary wall addition does not rescan a raw-authored session. Incomplete geometry and intervening edits invalidate the cache.
- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`449a837`](https://github.com/LTplus-AG/ifc-lite/commit/449a837b9846c5a978493d6f6297955f59607236), [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b), [`63a0246`](https://github.com/LTplus-AG/ifc-lite/commit/63a0246ffaebf32c0a5f26a158f0214a87c3b5bc), [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32), [`b085c65`](https://github.com/LTplus-AG/ifc-lite/commit/b085c65b50c4355e5d0db202f4f486f5703b48c9), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`23c730d`](https://github.com/LTplus-AG/ifc-lite/commit/23c730d90bc545dc9c5bfe083bceaf63d56eafe7), [`22777ff`](https://github.com/LTplus-AG/ifc-lite/commit/22777ff1da1b15770b42f890d0e1abb587e5a62d), [`5558939`](https://github.com/LTplus-AG/ifc-lite/commit/55589392fb1f67b89f79283996668eebcb867bb3), [`ee3786b`](https://github.com/LTplus-AG/ifc-lite/commit/ee3786b45a038e2ad727879eb47bb13aad1022b2), [`9a8ef4c`](https://github.com/LTplus-AG/ifc-lite/commit/9a8ef4c2412c926c16beaae7b2b8be387bd25cc6), [`cd4af81`](https://github.com/LTplus-AG/ifc-lite/commit/cd4af8155f5b42ed8e4710d3c0846a2b7326c252), [`646946f`](https://github.com/LTplus-AG/ifc-lite/commit/646946f3c1594bf126c29ee2c59d24759304daf5), [`d8fbc55`](https://github.com/LTplus-AG/ifc-lite/commit/d8fbc550f6d8030ba61663d058fe02063291801a), [`99e0b87`](https://github.com/LTplus-AG/ifc-lite/commit/99e0b874ac286aa0c9b4f9a27aa2adea32e6465c), [`baf4bdd`](https://github.com/LTplus-AG/ifc-lite/commit/baf4bdd632727134c1b694bdee8f9e8d2e3b0d2f), [`d136dfb`](https://github.com/LTplus-AG/ifc-lite/commit/d136dfb006619f6c5ad0d0a04abef6bfba66e7ec), [`e885a5e`](https://github.com/LTplus-AG/ifc-lite/commit/e885a5e05e4f72048077c0f47245bd8b02627c26), [`3a08e6c`](https://github.com/LTplus-AG/ifc-lite/commit/3a08e6c2ee182a6e45741e7d1773a2e4bdc5b986), [`4877fa5`](https://github.com/LTplus-AG/ifc-lite/commit/4877fa5116e999450190c8bc6ac6b8d0514d17bd), [`a6654c0`](https://github.com/LTplus-AG/ifc-lite/commit/a6654c05850e2a46a12de659aa2b4c581b0d88f7), [`b64ba30`](https://github.com/LTplus-AG/ifc-lite/commit/b64ba30c3382bf91c8db11ab3883614f576b8fd0), [`7b15e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7b15e6b08b4529e2ebf422748fb6ba36d47cd196)]:
  - @ifc-lite/sdk@10.0.0

## 2.12.1

### Patch Changes

- Updated dependencies [[`af23dac`](https://github.com/LTplus-AG/ifc-lite/commit/af23dac7f84b3bdcc2a179359521600406e07c4e)]:
  - @ifc-lite/extensions@0.12.0

## 2.12.0

### Minor Changes

- [#7476](https://github.com/LTplus-AG/ifc-lite/pull/7476) [`0eeb6cb`](https://github.com/LTplus-AG/ifc-lite/commit/0eeb6cb8e6c752ba33e249820fc1f776493fc515) Thanks [@louistrue](https://github.com/louistrue)! - Expose network-denial dispatch provenance so durable BCF hosts distinguish preflight refusal from a redirect received after a possible committed write.

### Patch Changes

- Updated dependencies [[`d656e9a`](https://github.com/LTplus-AG/ifc-lite/commit/d656e9ab00d4d89e04846aa4b44ef9ccaea6a44b)]:
  - @ifc-lite/sdk@9.2.0

## 2.11.0

### Minor Changes

- [#6761](https://github.com/LTplus-AG/ifc-lite/pull/6761) [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849) Thanks [@louistrue](https://github.com/louistrue)! - Expose native mesh alignment through one shared atomic planner for viewer, SDK, sandbox and MCP.

- [#6645](https://github.com/LTplus-AG/ifc-lite/pull/6645) [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f) Thanks [@louistrue](https://github.com/louistrue)! - Add shared semantic datasets, profile validation, read-only SPARQL providers, portable workspaces and model revision identity strategies. Expose the canonical capability-gated network implementation through a lightweight sandbox/network entry point.

- [#6786](https://github.com/LTplus-AG/ifc-lite/pull/6786) [`f04a972`](https://github.com/LTplus-AG/ifc-lite/commit/f04a97289d3130a1d7dc9df056c8b9c5b6d25791) Thanks [@louistrue](https://github.com/louistrue)! - Support explicit authorization for exact literal loopback HTTP origins in shared networking and semantic providers, CLI queries and fixed relay upstreams. Preserve HTTPS defaults, exact host grants, redirect denial and request limits. The viewer local grant is ephemeral and cancels pending retrievals when revoked; portable local endpoint settings never restore authority.

- [#7345](https://github.com/LTplus-AG/ifc-lite/pull/7345) [`fe3070c`](https://github.com/LTplus-AG/ifc-lite/commit/fe3070cfb18853dd857554615160806a607dbae2) Thanks [@louistrue](https://github.com/louistrue)! - Add source- and Root-pinned generic IfcGroup creation, complete membership
  replacement, and safe removal through one canonical native graph owner. SDK,
  CLI and sandbox hosts share the same lifecycle; the viewer records one Undo.

- [#6801](https://github.com/LTplus-AG/ifc-lite/pull/6801) [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9) Thanks [@louistrue](https://github.com/louistrue)! - Read tasks' output products from `IfcRelAssignsToProduct` ([#6749](https://github.com/LTplus-AG/ifc-lite/issues/6749)). buildingSMART's construction-scheduling examples link each `IfcTask` to the product it builds this way: the task goes in `RelatedObjects` and the product in `RelatingProduct`. Before this change only `IfcRelAssignsToProcess` inputs were read, so these schedules reached the Gantt with no products. Each task now has `outputProductExpressIds` / `outputProductGlobalIds`, kept separate from the input lists. `taskProductExpressIds` / `taskProductGlobalIds` return inputs and outputs together. The 4D animation, Gantt ↔ 3D selection, the Properties schedule card, charts and product unassign all use both lists. Edited exports write outputs back as `IfcRelAssignsToProduct` and remove the original relation. Cost items assigned to the same product are kept. In sandbox scripts, outputs appear as `OutputProductExpressIds` / `OutputProductGlobalIds`.

### Patch Changes

- [#6760](https://github.com/LTplus-AG/ifc-lite/pull/6760) [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc) Thanks [@louistrue](https://github.com/louistrue)! - Accept canonical parameterized column, beam and member profiles through the sandbox store bridge.

- [#6676](https://github.com/LTplus-AG/ifc-lite/pull/6676) [`29e1088`](https://github.com/LTplus-AG/ifc-lite/commit/29e1088dda6777f7086bd122208ce7bda8db1d89) Thanks [@louistrue](https://github.com/louistrue)! - Expose canonical parameterised column, beam and member sections and column RefDirection in SDK types; preserve rectangular interfaces and existing runtime validation.
- Updated dependencies [[`3f681d9`](https://github.com/LTplus-AG/ifc-lite/commit/3f681d952dc2bae1dc715210354cf2705b1edac0), [`b4899b0`](https://github.com/LTplus-AG/ifc-lite/commit/b4899b017f037ad629ee2b8a5fa34cdf56e8af72), [`06c45b2`](https://github.com/LTplus-AG/ifc-lite/commit/06c45b21a478f62c5ea8c89a0a8dd0c09fc43e69), [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849), [`7d33d8c`](https://github.com/LTplus-AG/ifc-lite/commit/7d33d8cd6917c6a0df5d1b3e6aca741e554c8ba7), [`0e2f612`](https://github.com/LTplus-AG/ifc-lite/commit/0e2f612fe205f08ab10314abd95f0319dba2cba5), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f), [`29e1088`](https://github.com/LTplus-AG/ifc-lite/commit/29e1088dda6777f7086bd122208ce7bda8db1d89), [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7), [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`fe3070c`](https://github.com/LTplus-AG/ifc-lite/commit/fe3070cfb18853dd857554615160806a607dbae2), [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9), [`525cfba`](https://github.com/LTplus-AG/ifc-lite/commit/525cfba75d3e124d3dae51134cb43a87c258a8d9)]:
  - @ifc-lite/sdk@9.1.0
  - @ifc-lite/extensions@0.11.0

## 2.10.0

### Minor Changes

- [#6541](https://github.com/LTplus-AG/ifc-lite/pull/6541) [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb) Thanks [@louistrue](https://github.com/louistrue)! - Expose canonical atomic wall joins through SDK, sandbox and MCP. Protect hosted cuts at joined end faces and use shared compound recording to restore complete earlier overlay graphs in one undo.
  
  The SDK backend contract now requires `StoreBackendMethods.joinWalls`. Third-party backends must implement this method when upgrading.
  
  `joinWallsInStore` now refuses unreadable hosted opening geometry and cuts that would extend beyond either joined end face. These calls previously succeeded, so callers must handle the expanded runtime error contract when upgrading `@ifc-lite/create`.

### Patch Changes

- Updated dependencies [[`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb)]:
  - @ifc-lite/sdk@9.0.0

## 2.9.0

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

### Patch Changes

- Updated dependencies [[`bffa875`](https://github.com/LTplus-AG/ifc-lite/commit/bffa875a07ed2b4e3e61e12bc25966278f346d6a), [`632d6f1`](https://github.com/LTplus-AG/ifc-lite/commit/632d6f1195453b76cc29c4ca3a0f1a7e743bd653), [`fe7f513`](https://github.com/LTplus-AG/ifc-lite/commit/fe7f5130cb1d1d84a694b98f11b734d9ed74e28e), [`b8b8c8f`](https://github.com/LTplus-AG/ifc-lite/commit/b8b8c8fd231df458c1a1af411c98c6d8ee316b77), [`c94feac`](https://github.com/LTplus-AG/ifc-lite/commit/c94feacf6684a27b99876cc48f1e569bc98d09d2)]:
  - @ifc-lite/sdk@8.0.0
  - @ifc-lite/extensions@0.10.1

## 2.8.0

### Minor Changes

- [#5935](https://github.com/LTplus-AG/ifc-lite/pull/5935) [`dff671e`](https://github.com/LTplus-AG/ifc-lite/commit/dff671efe29d9bbc4a1f455fc6b0526d85fb461b) Thanks [@louistrue](https://github.com/louistrue)! - Add OpenCDE Documents API flow nodes and `model.openFromSource` ([#5634](https://github.com/LTplus-AG/ifc-lite/issues/5634), [#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phase 3.4).
  
  `@ifc-lite/flow-nodes` gains `documents.queryVersions` (polls `POST /document-versions` with the previous ETag; outputs a versions table, the new ETag and `changed`, which is `false` on a 304), `documents.download` (downloads a version's file as base64 with its name, size and content type) and `model.openFromSource` (opens downloaded bytes as a model through the new optional `FlowHost.openModel`, gated by the `openModel` backend feature). Every Documents API request goes through `coreNetworkRequest` with the graph's `network.fetch:<host>` grants; the bearer token param takes `{{secret:NAME}}`. `model.select` and `model.byType` gain an optional `modelId` input, so a read can be wired to run after, and on, an opened model.
  
  `@ifc-lite/sandbox`: `coreNetworkRequest` accepts `responseType: 'bytes'` and then returns the capped body as `NetworkResponse.bytes`, unmangled by a text decode. A new `allowNotModified: true` option returns a 304 Not Modified as a response; without it a 304 is still refused like every other 3xx, so existing `http.request` and `bim.network.fetch` behaviour is unchanged.
  
  `ifc-lite flow run` (`@ifc-lite/cli`) and MCP's `run_flow` (`@ifc-lite/mcp`) implement `openModel` with their own loaders: the opened model becomes the one the rest of the run (and the CLI's `--out`) works on, and MCP registers it for later tool calls. The viewer loads it through `addModel`, the same path as a dropped file.

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/sdk@7.1.3

## 2.7.0

### Minor Changes

- [#5446](https://github.com/LTplus-AG/ifc-lite/pull/5446) [`e40213f`](https://github.com/LTplus-AG/ifc-lite/commit/e40213f0806bf40fcbd1a93bce68fb7ad791bcef) Thanks [@louistrue](https://github.com/louistrue)! - Add outbound network requests and environment secrets to flow graphs ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phases 3.3/3.5), deny-by-default throughout.
  
  `@ifc-lite/extensions` gains a `secret` capability scope: `secret.read:<NAME>` grants a graph read access to one named env var, with a strict exact-match target (`[A-Z][A-Z0-9_]*`, no glob, no universal wildcard) — the one capability target grammar stricter than the general pattern grammar.
  
  `@ifc-lite/sandbox` gains `bim.network.fetch`, gated by a new `network` permission (off by default) plus an exact-host allow-list re-checked on every call against the running graph's actual `network.fetch:<host>` grants. Requests are restricted to `https:`, matched against `new URL(url).hostname` (never the raw URL string, so userinfo/suffix spoofing is rejected by construction), refuse every redirect, cap the response body mid-stream, enforce a combined timeout/abort signal, and strip `Host`/`Cookie`/hop-by-hop headers. The core request logic (`network-request.ts`) is the single implementation shared by the sandbox bridge and the new `HttpRequest` flow node.
  
  `@ifc-lite/flow-nodes` gains the `http.request` node and a `secrets.ts` module: a node param may reference `{{secret:NAME}}`, validated against the graph's declared `secret.read:<NAME>` capabilities and the real environment BEFORE a run starts (an undeclared or unset reference is a validation error, never a silently empty string), then substituted into a throwaway copy of the document. Every resolved secret at least 6 characters long is redacted (`<secret:NAME>`) from run logs, node outputs, and errors — applied at the outer boundary, so a secret that comes back inside a fetched response body is still caught.
  
  Secrets resolve from `process.env` ONLY in `ifc-lite flow run` (`@ifc-lite/cli`) and MCP's `run_flow` (`@ifc-lite/mcp`), which now also redact their `--json`/tool-result output. The viewer's `HostFeatures.secrets` stays always-empty (the browser has no `process.env`), so a graph referencing a secret is reported `unavailable` before it runs, not mid-run; `HostFeatures.network` is `true` there too, so `http.request` runs subject to the browser's own CORS enforcement, surfacing a blocked cross-origin request as an explicit CORS-likely error rather than a silent empty result.
  
  `@ifc-lite/flow` now owns the `{{secret:NAME}}` grammar (`referencedSecrets`, `replaceSecretRefs`), and `checkAvailability` reports a node whose params reference a secret the host lacks as `unavailable`, so `flow validate` no longer calls such a graph runnable.

- [#5928](https://github.com/LTplus-AG/ifc-lite/pull/5928) [`4c7bd47`](https://github.com/LTplus-AG/ifc-lite/commit/4c7bd47e5e8c9bf62d88af6260cc6384a77e0cdf) Thanks [@louistrue](https://github.com/louistrue)! - A Script node that calls `bim.network.fetch` is no longer served a stale memoised result on a rerun ([#5634](https://github.com/LTplus-AG/ifc-lite/issues/5634)). `NodeRunContext` gains an optional `markVolatile()`: a node calls it when a run's result came from outside the graph, and the scheduler then does not memoise that run. `script.run` / `script.list` call it only when the evaluation actually sent a request, so a script that never touches the network stays memoised. The sandbox's `SandboxConfig.network` accepts a `transport`, and the Script node now routes `bim.network.fetch` through the host's `networkTransport`, as `HttpRequest` already did.

### Patch Changes

- Updated dependencies [[`e40213f`](https://github.com/LTplus-AG/ifc-lite/commit/e40213f0806bf40fcbd1a93bce68fb7ad791bcef), [`a3dfacb`](https://github.com/LTplus-AG/ifc-lite/commit/a3dfacb2862d1db09267ebe52707193630c35ff7)]:
  - @ifc-lite/extensions@0.10.0
  - @ifc-lite/sdk@7.1.2

## 2.6.1

### Patch Changes

- Updated dependencies [[`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8), [`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8), [`b0d489e`](https://github.com/LTplus-AG/ifc-lite/commit/b0d489ea7270b84c1d373b5e340fc09ba0c798e6)]:
  - @ifc-lite/sdk@7.0.0

## 2.6.0

### Minor Changes

- [#5017](https://github.com/LTplus-AG/ifc-lite/pull/5017) [`55d4354`](https://github.com/LTplus-AG/ifc-lite/commit/55d43541c7dfce6006d391a5034169ea54014d5f) Thanks [@louistrue](https://github.com/louistrue)! - Expose the loaded-model `bim.store` cost-authoring methods to sandbox scripts and generated BIM globals.

### Patch Changes

- [#5016](https://github.com/LTplus-AG/ifc-lite/pull/5016) [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837) Thanks [@louistrue](https://github.com/louistrue)! - Add the loaded-model cost-authoring foundation: mutation-aware cost reads, effective created-record export, schema-consistent cost builders, relationship assignment, reference-safe removal, and StoreEditor entity-type/schema lookup.
- Updated dependencies [[`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837), [`55d4354`](https://github.com/LTplus-AG/ifc-lite/commit/55d43541c7dfce6006d391a5034169ea54014d5f)]:
  - @ifc-lite/sdk@6.4.0

## 2.5.0

### Minor Changes

- [#4867](https://github.com/LTplus-AG/ifc-lite/pull/4867) [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053) Thanks [@louistrue](https://github.com/louistrue)! - Expose the canonical IFC 5D cost read model and decimal evaluation through
  `bim.cost`, CLI/headless and MCP backends, MCP tools, viewer-local SDK calls,
  remote capability reporting, and the sandbox bridge.
  
  Bound public cost-evaluation precision to 1 through 10,000 significant digits
  so caller-controlled division cannot request impractical decimal output.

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

- Updated dependencies [[`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744), [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053)]:
  - @ifc-lite/sdk@6.2.0

## 2.4.0

### Minor Changes

- [#4835](https://github.com/LTplus-AG/ifc-lite/pull/4835) [`863a60e`](https://github.com/LTplus-AG/ifc-lite/commit/863a60ea70034cb8b5c2ebd27e7153a312556c6c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add IfcWorkCalendar / IfcWorkTime / IfcRecurrencePattern support to the 4D scheduling pipeline: calendars and their working / exception times are now extracted, round-tripped losslessly on export, and readable from `bim.schedule.data()`. `IfcCreator.addIfcWorkCalendar` (plus the `assignCalendarToTasks` alias) authors them, exposed through `bim.create.*`. Calendars are surfaced read-only — deriving working-day-aware task dates from a recurrence pattern is not implemented.

### Patch Changes

- [#4822](https://github.com/LTplus-AG/ifc-lite/pull/4822) [`a46657b`](https://github.com/LTplus-AG/ifc-lite/commit/a46657b63fc2848c3fc2b26359fdf511662b6368) Thanks [@louistrue](https://github.com/louistrue)! - Keep an explicit empty entity list distinct from an omitted list when resetting viewer colors, so a zero-match reset is a no-op instead of clearing every override.
- Updated dependencies [[`a46657b`](https://github.com/LTplus-AG/ifc-lite/commit/a46657b63fc2848c3fc2b26359fdf511662b6368), [`863a60e`](https://github.com/LTplus-AG/ifc-lite/commit/863a60ea70034cb8b5c2ebd27e7153a312556c6c)]:
  - @ifc-lite/sdk@6.1.0

## 2.3.1

### Patch Changes

- [#4748](https://github.com/LTplus-AG/ifc-lite/pull/4748) [`36fa88e`](https://github.com/LTplus-AG/ifc-lite/commit/36fa88e8862416ac6a9f493135c6fdfca793d0eb) Thanks [@louistrue](https://github.com/louistrue)! - `bim.export.ifc()` no longer exports the whole model when an isolation filter matched nothing. The ref list carried two meanings on one argument: a non-empty array isolated to those entities, and an empty array meant "no filter, export everything". A caller whose filter matched zero entities passed the empty array and got every entity back, reported as success. That is the same null-vs-empty collapse [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364)/[#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) removed from the GLB and OBJ bindings and [#4659](https://github.com/LTplus-AG/ifc-lite/issues/4659) from the JSON-LD and STEP ones, and it is why every in-repo caller had to carry its own zero-match guard to stay safe. The viewer's MCP playground `export_ifc` had none, so `global_ids` that matched nothing staged the entire model as a download and described it as the requested subset.
  
  `refs` is now optional: omit it (or pass `undefined`/`null`) for "no isolation filter", and pass an array for an active one. An active filter that matched nothing is refused with an error instead of widened back to a whole-model export. The check lives in `ExportNamespace.ifc`, the one point every surface (CLI, MCP, playground, sandboxed scripts, viewer) reaches a STEP export through, and the absence travels down with the call: a backend now receives `undefined` for "no filter" and never an empty array. The viewer's export adapter, which needs a model id and so refuses an empty ref list, uses that to export the active model whole; the sandbox bridge keeps an omitted `entities` argument omitted rather than turning it into `[]` (`bim.export.csv()` still answers an empty list, unchanged).
  
  **Migration:** replace `bim.export.ifc([], options)` with `bim.export.ifc(undefined, options)` (or `bim.export.ifc()`), which is the same whole-model export. A call site that builds `refs` from a query keeps passing the array and now gets an error rather than the whole model when the query matched nothing. A custom `BimBackend` sees `undefined` where it used to see `[]` for an unfiltered export.
- Updated dependencies [[`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544), [`36fa88e`](https://github.com/LTplus-AG/ifc-lite/commit/36fa88e8862416ac6a9f493135c6fdfca793d0eb)]:
  - @ifc-lite/sdk@6.0.0

## 2.3.0

### Minor Changes

- [#4677](https://github.com/LTplus-AG/ifc-lite/pull/4677) [`4db9471`](https://github.com/LTplus-AG/ifc-lite/commit/4db9471098a42ed948c4920cce1cb71a99d60d6a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added `bim.structural` — a read-only query surface over the structural analysis data `extractStructuralOnDemand` already parses (analysis models, members, connections, actions/reactions, load groups, result groups). `bim.structural.data()` returns the full extraction plus `loadsTruncated`; `analysisModels()`, `members()`, `connections()`, `activities()`, `loadGroups()` and `resultGroups()` are convenience accessors over the same collections. Every consumer of `data()` — the SDK namespace, the sandbox script bridge, and both headless backends (CLI, MCP) plus the viewer's local backend — forwards `loadsTruncated` unchanged rather than defaulting it away, so a caller reading an applied load's configuration can tell a genuinely small load tree from one a reader bound (nesting depth, node budget, or a cycle guard) cut short.
  
  This is layer 3 of [#4206](https://github.com/LTplus-AG/ifc-lite/issues/4206)'s six-layer structural analysis stack (semantic extraction, the read model, this query surface). A properties-card / panel UI, geometry, and a write/round-trip serializer remain out of scope for this change.

### Patch Changes

- Updated dependencies [[`4db9471`](https://github.com/LTplus-AG/ifc-lite/commit/4db9471098a42ed948c4920cce1cb71a99d60d6a)]:
  - @ifc-lite/sdk@5.1.0

## 2.2.4

### Patch Changes

- Updated dependencies [[`9a271dc`](https://github.com/LTplus-AG/ifc-lite/commit/9a271dcb19dff2f9bca72fc3505ce5a71b3e800b), [`4c9a88d`](https://github.com/LTplus-AG/ifc-lite/commit/4c9a88d80b9ba9631be97050d896b5f5834d3628), [`4c9a88d`](https://github.com/LTplus-AG/ifc-lite/commit/4c9a88d80b9ba9631be97050d896b5f5834d3628)]:
  - @ifc-lite/sdk@5.0.0

## 2.2.3

### Patch Changes

- [#4097](https://github.com/LTplus-AG/ifc-lite/pull/4097) [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Finish renaming the BCF "issues" language to "topics" across the app, docs, and package-facing text. Per the BCF-XML specification, `Topic` is the container element and `Issue` is only one `TopicType` value among several (Request, Comment, Error, Warning, Info); the previous patch fixed the BCF panel's own title, heading, empty-state copy, and topic-title placeholder, and left the rest of the product inconsistent.
  
  Remaining app-visible surfaces now fixed: the Analyze ribbon's "BCF issues" toggle button (a fourth site, alongside the command palette, main toolbar, and workspace-panel controls fixed previously), the compare panel's "Create BCF issue" affordance and "Issue for" header, the auto-created BCF project's default name (`<model>_Issues` → `<model>_Topics`, matching the BCF panel's own default), the landing-page hero animation's "Issue" step label, the MCP playground's BCF category blurb and example export path, and BCF-related copy across three in-app tours (`bcf`, `compare`, `clash`) — tour titles/descriptions plus five step titles/bodies.
  
  Docs updated to match: `docs/index.md`, `README.md`, `docs/guide/quickstart.md`, `docs/guide/bcf.md`, `docs/api/typescript.md`, and the CLI guide/reference's `bcf` examples (`--out topic.bcf`, `bcf list topics.bcf`), which also renamed the example filenames for consistency — they are illustrative only; the CLI has no default BCF filename.
  
  Also reworded now-inconsistent internal comments and JSDoc in the touched files, `@ifc-lite/bcf`'s package README and `createTopic` doc comment, `@ifc-lite/bcf-api`'s README, `@ifc-lite/sdk`'s `bim.bcf` namespace docs, `@ifc-lite/mcp`'s `bcf` tool docblock and fire-rating prompt template, and `@ifc-lite/sandbox`'s clash-to-BCF tool description — all comment/doc-only, no behavior change beyond the CLI's `bcf create` usage-message example (`--title "Issue"` → `--title "Missing door"`, matching the `--help` listing).
  
  Left deliberately unchanged: `bcfHelpers.tsx`'s `TOPIC_TYPES` list and every other real `TopicType` spec value (including the MCP `bcf` tool's `type` default and the sandbox playground's `topicType` default, both `'Issue'`), `ClashPanel`'s unrelated clash-detection "issues", GitHub issue-number references, and `registry.ts`'s `id: 'bcf'` panel key.
- Updated dependencies [[`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101)]:
  - @ifc-lite/sdk@4.0.2

## 2.2.2

### Patch Changes

- [#3472](https://github.com/LTplus-AG/ifc-lite/pull/3472) [`c4fb369`](https://github.com/LTplus-AG/ifc-lite/commit/c4fb36908b350829e73217851c07d9a2e6de74fb) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.query.entity(modelId, expressId)` built its `EntityRef` inline from the raw arguments, with type casts and no runtime check, instead of going through the shared `toRef()` helper that every other method in `bim.query` uses. A call that omitted an argument — `bim.query.entity('m1')` — therefore reached `sdk.entity()` with `expressId: undefined` instead of being rejected first.
  
  `entity()` now builds its ref via `toRef()` and returns `null` when the ref is unusable, matching the rest of `bim.query`. A script that passes a real `(modelId, expressId)` pair is unaffected, and so is a wrong-typed one: the bridge coerces argument 0 with `getString` and argument 1 with `getNumber` before the handler runs, so `bim.query.entity(42, '7')` arrived — and still arrives — as `('42', 7)`.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

- [#3496](https://github.com/LTplus-AG/ifc-lite/pull/3496) [`8b975fe`](https://github.com/LTplus-AG/ifc-lite/commit/8b975fec2769ba8f1787075ecb7785bb3bc06ac0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.viewer.resetColors()` in sandbox scripts always reset every color override in the model. The SDK method it wraps (`resetColors(refs?: EntityRef[])`) already supports resetting only the given entities' colors, but the sandbox schema declared `resetColors` with zero parameters, so a script had no way to pass any — the capability was unreachable from user scripts, the editor's completions, and the LLM system prompt. `resetColors` now takes an optional `entities` argument and forwards it; calling it with no arguments still resets everything.

- [#3471](https://github.com/LTplus-AG/ifc-lite/pull/3471) [`cd6f54f`](https://github.com/LTplus-AG/ifc-lite/commit/cd6f54f48e0c3d9013d13f1b9a95d495287b3b45) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `toRef()` accepting a `NaN`, `Infinity`, negative, or fractional `expressId`.
  
  The bridge boundary shared by `bim.mutate`, `bim.store`, and `bim.query` checked `typeof ref.expressId === 'number'` but not that the number was a finite positive integer. `bridge-store.ts`'s `requireStoreyId` already enforced `Number.isInteger(id) && id > 0` for storey ids; `toRef` is now held to the same standard, since every call site trusts a non-null result as naming a real entity.
  
  Concretely, this closes a silent-failure path: a script that computes an express id from parsed data (a CSV join is the documented use case) and passes a `NaN` or fractional value into `bim.mutate.setProperty`/`setAttribute`/`deleteProperty` used to record the mutation under a key no real entity has and no export path ever emits, with no exception — the script reported success while the edit went nowhere. `toRef` now returns `null` for these shapes. Of the 22 call sites, 5 throw `Error` on a `null` ref (the three in `bridge-mutate.ts` and the two in `bridge-store.ts`, e.g. `bim.mutate.setProperty: invalid entity reference`), so on those the behaviour changes from silent no-op to a thrown error. The other 17, all the read paths in `bridge-query.ts`, return an empty result on a `null` ref (`[]`, `null`, or an empty relationship object), so a bad express id there stops reaching the SDK and reads as "no data" instead.
  
  This is an observable behaviour change: a script that was previously computing a bad express id and "succeeding" (the mutation was simply lost) will now throw from `bim.mutate`/`bim.store` instead, and get an empty result back from `bim.query`. A script that only ever passes valid express ids is unaffected.
- Updated dependencies [[`f98e601`](https://github.com/LTplus-AG/ifc-lite/commit/f98e601e5efc749088949665e41efd44f1b889c4), [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9), [`c1390f3`](https://github.com/LTplus-AG/ifc-lite/commit/c1390f38e32f7a345a4f2651b8a3b6d849e56af6)]:
  - @ifc-lite/sdk@4.0.0

## 2.2.1

### Patch Changes

- [#2992](https://github.com/LTplus-AG/ifc-lite/pull/2992) [`409520e`](https://github.com/LTplus-AG/ifc-lite/commit/409520ee2e940866b126c3433cc10d0fe110d645) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bim.export.ifc()` (and any other `returns: 'value'` bridge method) handing a sandboxed script `{ "0": …, "1": … }` instead of a real array when the SDK returns a `Uint8Array`.
  
  `marshalValue` walked non-array objects with `Object.entries`, and a typed array's own enumerable properties are its indices — so the marshalled value had no `.length`, failed `Array.isArray()`, and was not iterable. `sdk.export.ifc()` returns `Uint8Array` chunks once STEP output exceeds V8's string-length limit, so this only showed up on large exports: a script that worked fine against a small model silently got junk on a large one. `marshalValue` now detects any `ArrayBuffer`-backed view and converts it with `Array.from()` before marshalling, the same fix already applied to the sandbox's other value-marshalling path. `DataView` (no index keys to begin with) and `BigInt64Array` / `BigUint64Array` (bigint elements have no representation here and would marshal to an array of `null`s indistinguishable from real data) are excluded and keep their previous object shape, and a view whose `ArrayBuffer` has been detached — what transferring it to a worker leaves behind — degrades to `{}` instead of throwing out of the whole `bim.*` call.
- Updated dependencies [[`7ff31ba`](https://github.com/LTplus-AG/ifc-lite/commit/7ff31ba854671a9ca3ebbf30b15e928e1b52a8b9), [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`4a8fe77`](https://github.com/LTplus-AG/ifc-lite/commit/4a8fe77707127d251702610490f53430610e4ef7), [`945c4d7`](https://github.com/LTplus-AG/ifc-lite/commit/945c4d7a773614dd664feb9490e13372782a543b), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b)]:
  - @ifc-lite/sdk@3.0.0

## 2.2.0

### Minor Changes

- [#2509](https://github.com/LTplus-AG/ifc-lite/pull/2509) [`aae389a`](https://github.com/LTplus-AG/ifc-lite/commit/aae389a7a73441acdb30a277568e21e6490d1763) Thanks [@louistrue](https://github.com/louistrue)! - Survive the upstream QuickJS teardown abort ([#1922](https://github.com/LTplus-AG/ifc-lite/issues/1922)) by retiring the WASM module it poisons, instead of leaving every later sandbox in the process on it.

  A script that exhausts the memory limit inside a _drained promise job_ — the reported shape is the post-`await` body of an `async function run()` — leaves objects orphaned on `rt->gc_obj_list` with leaked refcounts, and upstream `JS_FreeRuntime` asserts that list is empty. `runtime.dispose()` therefore comes back as `Aborted(Assertion failed: list_empty(&rt->gc_obj_list))`. That is an emscripten `abort()`, and its `ABORT` flag is latched **per module instance** — so on the process-wide module behind `getQuickJS()`, which every sandbox shared, the first abort was also the last one that could report itself: a second runtime left in exactly the same broken state disposed "successfully" while silently leaking whatever `JS_FreeRuntime` had not reached (measured: `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1) -> ABORT`, `[#2](https://github.com/LTplus-AG/ifc-lite/issues/2) -> CLEAN`). In the browser the shared module also took scripting down with it until a page reload.

  The abort itself is upstream and still unfixed — quickjs-emscripten 0.32 exposes no GC entry point, and forcing a collection, lifting the limit, re-draining the job queue and skipping the context free were all measured against the reproducer and all still abort. What is new is that it is no longer terminal:

  - `Sandbox` now acquires its module through this package's own cache (`newQuickJSWASMModule()`, which is exactly what `getQuickJS()` memoizes) and remembers which instance its runtime came from.
  - A `runtime.dispose()` that aborts retires that module, so the _next_ `Sandbox.init()` instantiates a fresh one — measured at 1-5 ms and ~1-2 MB, and only ever on this path. A later abort then reports itself again, because the new module's latch has not fired.
  - Retiring also unpins the poisoned module, which upstream's singleton held for the life of the process.
  - New `Sandbox.moduleRetired` tells a long-lived host (an extension runtime) that its sandbox is running on a module whose latch has fired: it still executes scripts, but can no longer report its own teardown, so it should be discarded and recreated.
  - `isSandboxRuntimeAborted()` is unchanged in shape and still latched, but is now documented as a diagnostic rather than a health check — a `true` no longer means scripting is dead.
  - `SandboxAbortError`'s message says the module was retired and the next sandbox will be fresh, instead of advising a reload.

  Minor rather than major: nothing is removed or renamed. The package's export list is unchanged (`check:api-surface` reports no diff), `isSandboxRuntimeAborted()` keeps its signature and its trigger — true iff a teardown abort has happened in this process — and every existing call still compiles and still means what it meant. What is added is `Sandbox.moduleRetired`; what changes is behaviour on a path that previously ended in a dead module, so no working caller can regress.

### Patch Changes

- Updated dependencies [[`63496ec`](https://github.com/LTplus-AG/ifc-lite/commit/63496ec0ae63c54c3bcbc5ecaec537877dc48831)]:
  - @ifc-lite/sdk@2.1.0

## 2.1.0

### Minor Changes

- [#2424](https://github.com/LTplus-AG/ifc-lite/pull/2424) [`dae94e2`](https://github.com/LTplus-AG/ifc-lite/commit/dae94e23f7514945ca60f7074f50f196a90dfc5d) Thanks [@louistrue](https://github.com/louistrue)! - Cancel clash detection when the script run that asked for it ends.

  A sandbox run that exceeded `limits.timeoutMs`, or a sandbox disposed mid-run, stopped _waiting_ for `bim.clash.run` / `bim.clash.matrix` but never stopped the engine: it kept intersecting geometry to completion in the background, on the user's machine, for a result that was discarded on arrival. The bridge now hands every call an `AbortSignal` and aborts it on both paths, and the clash namespace forwards it as `ClashSettings.signal`.

  `@ifc-lite/sandbox` is a minor rather than a patch because `BridgeCallContext.hostSignal` is new capability surface for schema authors, reachable through the `@ifc-lite/sandbox/schema` subpath. Nothing was removed or renamed.

  `ClashSettings.signal` also now works the way its name implies. The TypeScript engine checked it periodically but only yielded to the event loop when an `onProgress` callback was supplied — and every realistic canceller (a deadline timer, a cancel button, a host teardown) fires _from_ the event loop, so without `onProgress` the flag could never flip mid-run. A caller that supplies a signal now gets the periodic yields too, the check runs every 256 candidate pairs rather than every 1024, and the signal is rechecked immediately after each yield, since the yield is the window the abort arrives in.

  One bound is worth stating plainly: those handlers can only run during a yield, and the first yield comes after ~50 ms of held thread time, so a run that finishes inside that window completes rather than cancelling. Cancellation is for runs long enough to be worth cancelling.

  No API changed shape: `ClashSettings.signal` already existed, and cancellation stays opt-in for direct engine callers.

- [#2170](https://github.com/LTplus-AG/ifc-lite/pull/2170) [`b57f04c`](https://github.com/LTplus-AG/ifc-lite/commit/b57f04c45082bad7269e7f103f361b0947435cc4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Sandbox: serialize `eval()` per sandbox, and contain the upstream QuickJS teardown abort.

  `Sandbox.eval` no longer runs overlapping calls concurrently. The bridge's log buffer, its byte budget and the `truncated` flag are built once per sandbox and shared by every run, and `eval()` resets them before each script — so two overlapping calls fought over one buffer and either run's `ScriptResult.logs` could come back short, empty, or carrying the other run's entries. Each call now queues behind the one before it on a per-sandbox promise chain. Sequential callers see no change; a caller that fanned out concurrent evals on one sandbox now gets serialized execution and correct per-run logs. A failed run does not block the runs queued behind it.

  `Sandbox.dispose()` now reports the upstream `JS_FreeRuntime` abort as a `SandboxAbortError` naming the condition and the issue, instead of a bare emscripten assertion. That abort is upstream (`quickjs-emscripten`) and still cannot be prevented from here: an out-of-memory inside a drained promise job orphans objects with leaked refcounts, and forcing collection, lifting the memory limit, re-draining the job queue and skipping the context free were each measured — in a fresh process per trial — to abort anyway.

  New exports supporting that:

  - `SandboxAbortError` — thrown by `dispose()` when the runtime free aborts.
  - `isSandboxRuntimeAborted()` — whether an abort has occurred in this process. It matters because emscripten latches its `ABORT` flag: only the _first_ abort throws, so every later broken teardown reports a false clean. A host that cares should reload rather than keep trusting sandbox teardown.
  - `Sandbox.disposed` — a disposed sandbox now rejects `eval()` with "Sandbox disposed" instead of the misleading "Sandbox not initialized. Call init() first." That holds for a `dispose()` arriving _during_ a run too: disposal is re-checked after the TypeScript transpile, which is the run's only suspension point, so a React cleanup firing mid-eval rejects with "Sandbox disposed" rather than `TypeError: Cannot read properties of null (reading 'evalCode')`. Runs queued behind it settle with the same error. `init()` is guarded the same way on both sides of its own suspension point (`await getModule()`): a disposed sandbox — including one disposed while `createSandbox()` was still in flight — now rejects `init()` with "Sandbox disposed" instead of building a QuickJS runtime, context and bridge that nothing will ever run in and nothing will ever free.

- [#2387](https://github.com/LTplus-AG/ifc-lite/pull/2387) [`0671811`](https://github.com/LTplus-AG/ifc-lite/commit/0671811856888b8b930d3068166cff286a21a8c2) Thanks [@louistrue](https://github.com/louistrue)! - Deliver async bridge results into the sandbox as real promises, and validate `ClashElement.tag` at the boundary ([#2305](https://github.com/LTplus-AG/ifc-lite/issues/2305)).

  A schema method whose `call` returns a Promise — `bim.clash.run` and `bim.clash.matrix` — was marshalled as an ordinary object, so the script received `{}` and the host work carried on unobserved. When it failed, the rejection escaped as an unhandled host rejection: a `ClashElement` without its `tag` produced an uncaught `TypeError: Cannot read properties of undefined (reading 'toUpperCase')` that killed the script run.

  Host promises are now handed to the realm via `vm.newPromise()` and settled between QuickJS job drains, bounded by the run's own timeout, so `await bim.clash.run(...)` returns the real result and a host rejection arrives as a catchable `bim.<namespace>.<method>: <message>` script error. `buildBridge` returns an additional `hostWork` queue for that drain. `bim.clash.run` / `bim.clash.matrix` also reject a `ClashElement` without a `tag` up front, naming the element index instead of failing deep inside the engine.

  Behaviour change for fire-and-forget scripts: a script that calls `bim.clash.run(...)` without awaiting it used to return instantly (with `{}`), because the host work was never waited on. `eval()` now waits for in-flight host work before resolving, bounded by the run's `timeoutMs`, so such a script takes as long as the work it started — or reports `interrupted` if that exceeds the budget.

  Also fixed alongside it: disposing a sandbox while a run is parked on host work used to leave the eval-result handle alive, which made `runtime.dispose()` trip the `JS_FreeRuntime` assertion and poison the shared WASM module for the rest of the document (the [#1922](https://github.com/LTplus-AG/ifc-lite/issues/1922) failure mode); a run that gives up waiting no longer makes every later run on the same sandbox wait for the same stalled promise; and an error message that already names its own method is no longer prefixed twice (`bim.clash.run: bim.clash.run: ...`).

  An async method's resolved value is converted by its own declared `returns` type, the same `marshalReturn` treatment the synchronous path applies, so a `returns: 'string'` or `returns: 'void'` method cannot diverge from its schema just because it is asynchronous. The rejection path can no longer strand a guest promise when the rejection value resists description (a throwing `toString` / `Symbol.toPrimitive`), and the `tag` validator describes a rejected value without `JSON.stringify`, which threw on a `bigint` and rendered `symbol`, `function` and `undefined` alike.

- [#2437](https://github.com/LTplus-AG/ifc-lite/pull/2437) [`a803c35`](https://github.com/LTplus-AG/ifc-lite/commit/a803c3599d777669341b69309e7dab20cdf16db0) Thanks [@louistrue](https://github.com/louistrue)! - Give `bim.clash` a real declared type surface, and stop the generated `bim` declarations from needing a hand-maintained copy of another package's types.

  Every `bim.clash` method was declared `Promise<unknown>` / `unknown[]` while the runtime returned a fully structured `ClashResult`. Sandbox scripts could not read `result.clashes` or `result.summary.total` off the declared type without a cast, even though both demonstrably exist — a declaration that lied by omission. `run` and `matrix` are now `Promise<BimClash.ClashResult>`, `group` takes `Pick<BimClash.ClashResult, "clashes"> & Partial<BimClash.ClashResult>` — exactly what the runtime accepts, since the guard requires only a `clashes` array — and returns `BimClash.ClashGroup[]`, `disciplineRules` returns `BimClash.ClashRule[]`, and `presets` returns `BimClash.ClashRulePreset[]` (a preset is the discipline _pair_, not a runnable rule). Narrowing `unknown` breaks nothing: nothing useful could be done with the old type, and `group` already rejected any argument without a `clashes` array.

  Those `BimClash.*` declarations are **extracted** from `packages/clash/src` by `scripts/generate-bim-globals.mjs` rather than transcribed into it, so `pnpm check:bim-globals` goes red when the engine's types change, and a type the surface reaches but the generator cannot resolve is a hard error instead of a silent omission.

  Also adds `SANDBOX_CONSOLE_LEVELS` and the `SandboxConsoleLevel` type as the single source for the console the sandbox installs, the `level` a `LogEntry` carries, and the generated ambient `console` declaration.

  **Why minor and not major** (raised in review on [#2437](https://github.com/LTplus-AG/ifc-lite/issues/2437), for `bim.clash.group`). The narrowed signatures are `tsReturn` / `tsParamTypes` **string values** inside `NAMESPACE_SCHEMAS`, read by a code generator. They are not TypeScript types in this package, and they materialise only in `apps/viewer/.../bim-globals.d.ts` — an unpublished app file of ambient declarations for user-authored sandbox scripts. `MethodSchema` still declares `tsReturn?: string` and `tsParamTypes?: (string | undefined)[]`, unchanged.

  So the published delta for a package consumer is: two additive exports, plus `LogEntry.level` restated as `SandboxConsoleLevel` — which resolves to `'log' | 'warn' | 'error' | 'info'`, the identical union, mutually assignable with what it replaced. Nothing is removed or renamed, which is what the house rule ties `major` to at >=1.0 (this package is 2.0.1).

  On the specific claim: `group` was `unknown[]` before this change, so its return goes `unknown[]` -> `ClashGroup[]`. That is a **narrowing of a return type** — covariant, so existing code holding the result as `unknown[]` still compiles.

  The direction that _would_ break callers is the parameter, since narrowing there is contravariant. Review caught it, and it was fixed rather than argued away: the parameter is `Pick<BimClash.ClashResult, "clashes"> & Partial<BimClash.ClashResult>`, which accepts everything the runtime accepts (the guard requires only a `clashes` array), so there is no contravariant break left to weigh.

### Patch Changes

- [#2334](https://github.com/LTplus-AG/ifc-lite/pull/2334) [`c777cad`](https://github.com/LTplus-AG/ifc-lite/commit/c777cadde939b4bc84b08bc0366d54d34601d66c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bim.store.addBeam` accepting `storeyExpressId: 0` in a sandboxed script. Every other `bim.store.addX` method (`addColumn`, `addWall`, `addSlab`, `addDoor`, `addWindow`, `addSpace`, `addRoof`, `addPlate`, `addMember`) shares `requireStoreyId`, which rejects `storeyExpressId <= 0` since EXPRESS ids are 1-based and `#0` is never a valid reference. `addBeam` alone duplicated the check inline and only rejected negative values, letting `0` through with a less specific downstream error (`resolveSpatialAnchor: storey #0 has no resolvable IfcLocalPlacement` instead of the bridge's own "storeyExpressId must be a positive integer" message). No entity was ever created either way — `resolveSpatialAnchor` throws before any STEP records are emitted — so this was an error-message inconsistency, not silent data corruption. `addBeam` now uses the same shared `requireStoreyId` helper as its siblings.

- [#2420](https://github.com/LTplus-AG/ifc-lite/pull/2420) [`07d5309`](https://github.com/LTplus-AG/ifc-lite/commit/07d53098b7e9099152300e705d8a41430831f81c) Thanks [@louistrue](https://github.com/louistrue)! - Fix the grammar of the `bim.clash.group` doc string: it now reads "By default, grouping uses `cluster`." The string is user-visible — it feeds the script editor's completions, the generated `bim` type surface, and the LLM system prompt. No API change.

- [#2449](https://github.com/LTplus-AG/ifc-lite/pull/2449) [`5d763d6`](https://github.com/LTplus-AG/ifc-lite/commit/5d763d6bde10c0232cbf28e7d8e4e956ebaf4ff1) Thanks [@louistrue](https://github.com/louistrue)! - Record why `EntityRelationshipsData`'s field names and the sandbox's dual-cased entity fields are not IFC-fidelity violations, so they stop being re-litigated.

  `voids` / `fills` / `groups` / `connections` hold the related **objects**, never the `IfcRel*` entities: `voids` is the `IfcOpeningElement`s that void a host, `fills` the `IfcOpeningElement` a filler sits in. Renaming them to `IfcRelVoidsElement` / `IfcRelFillsElement` would name each field after a type none of its members has, and IFC's own names for these traversals (`HasOpenings`, `FillsVoids`, `HasAssignments`, `ConnectedTo`) are inverse attributes holding the `IfcRel*` entity — so "use the exact EXPRESS name" has no name to offer. `openings` fails too, because `voids` **and** `fills` both hold `IfcOpeningElement`s and only the voids/fills pair distinguishes the two directions. `EntityRelationshipsData` now carries that reasoning, pinned by a parser test.

  `withAliases` keeps emitting every entity attribute under both spellings; its doc now names PascalCase as the canonical form (it is the EXPRESS spelling of `GlobalId`, `Name`, `Description` and `ObjectType`) and states why the camelCase half is kept rather than deprecated: sandbox scripts are user-authored with no version channel, and the script editor is CodeMirror with no TypeScript service, so a `@deprecated` tag would reach no one while a removal would break saved scripts silently at runtime. A new test pins the two spellings as symmetric — every attribute present under both, carrying one value — which an exact-shape assertion alone does not guarantee once a seventh attribute is added.

  **Scope for these two packages: documentation and tests only** — no runtime, signature or shape change in `@ifc-lite/sdk` or `@ifc-lite/sandbox`.

  The PR does migrate runtime code, but not in a published package. `apps/viewer`'s built-in template `construction-schedule.ts` moves from `e.type` / `e.globalId` to the canonical `e.Type` / `e.GlobalId` (identical values; it was the only shipped template still reading a `BimEntity` under the camelCase spelling). `@ifc-lite/viewer` is `"private": true` and carries no changeset for the same reason `apps/viewer/.../bim-globals.d.ts`, regenerated here, carries none: nothing in it is published to a registry.

- Updated dependencies [[`8d1972d`](https://github.com/LTplus-AG/ifc-lite/commit/8d1972d059fe5e8725fffbf661cc56bb6a23767b), [`5d763d6`](https://github.com/LTplus-AG/ifc-lite/commit/5d763d6bde10c0232cbf28e7d8e4e956ebaf4ff1)]:
  - @ifc-lite/sdk@2.0.3

## 2.0.1

### Patch Changes

- [#2062](https://github.com/LTplus-AG/ifc-lite/pull/2062) [`996f50f`](https://github.com/LTplus-AG/ifc-lite/commit/996f50f6749182f3eb3465bd390ce75fe68e549c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a double-free in `Sandbox.dispose()` when QuickJS teardown fails.

  An out-of-memory or CPU-timeout exception raised inside a drained promise job — an `async function run()` entry point that allocates, for example — leaves QuickJS holding objects with leaked refcounts. Upstream `JS_FreeRuntime` then trips `assert(list_empty(&rt->gc_obj_list))` and throws out of `runtime.dispose()` part-way through freeing the runtime (that abort is upstream in quickjs-emscripten and is not fixed here). `dispose()` left its `runtime` field set afterwards, so every later call — a React cleanup, an extension unload, a defensive re-dispose — re-entered `JS_FreeRuntime` on the same half-freed runtime.

  `dispose()` now clears each field before freeing it, so a step that throws is never retried. The failure is still reported to the caller.

- [#2081](https://github.com/LTplus-AG/ifc-lite/pull/2081) [`5befec5`](https://github.com/LTplus-AG/ifc-lite/commit/5befec5b6b73d2293f058b3c010c8553429f6178) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Derive the `esbuild.wasm` CDN fallback URL from the loaded `esbuild-wasm` host version instead of a hard-coded one.

  `transpile.ts` asked unpkg for `esbuild-wasm@0.27.3/esbuild.wasm` under a comment claiming it was "version-pinned to match installed package", while the package depended on `^0.28.1` and resolved 0.28.1. `esbuild.initialize()` rejects a host/binary version mismatch outright ("Host version does not match binary version"), so that fallback could not start: every embedder reaching it dropped to the regex transpiler instead of esbuild. A hard-coded literal and a `^` range cannot stay in step by construction, so the URL now interpolates `esbuild.version` from the module that was just imported — the same host whose version `initialize()` checks — and there is nothing left to keep in sync. The dependency range is unchanged.

  The CDN branch is only reached under bundlers that do not implement Vite's `?url` asset hint; the first-party viewer builds with Vite and takes the bundled-asset path, so it was never affected.

  Covered by `transpile-wasm-url.test.ts`, which mocks `esbuild-wasm` with a fabricated version and asserts the URL follows it, so a re-introduced literal fails CI.

- [#2063](https://github.com/LTplus-AG/ifc-lite/pull/2063) [`1dade49`](https://github.com/LTplus-AG/ifc-lite/commit/1dade49f39833b1d95eb8c5b78297f77bbddca15) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Report a sandbox CPU timeout that hits an `async` script body instead of returning a stale value.

  QuickJS surfaces an interrupted top-level body as an eval error, so a script that spins in its main body already failed with `interrupted`. But an `async` function body runs as a promise job, and `executePendingJobs()` reports no error when the CPU deadline cuts one short — so `eval()` returned the value the main body had produced before the job ran and reported success. A script whose real work happened inside `async function run()` could therefore time out and still look like it had completed.

  The sandbox now records whether its interrupt handler actually fired and, after draining the job queue, raises the same `ScriptError: interrupted` the main-body path already raises. Scripts whose jobs complete normally are unaffected and still return the main-body value.

- [#2096](https://github.com/LTplus-AG/ifc-lite/pull/2096) [`9b53852`](https://github.com/LTplus-AG/ifc-lite/commit/9b53852464b1329733cd954754923b16abf9060d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop captured log entries that cannot be sized from escaping the sandbox's host-memory budget.

  The bridge caps captured console output twice: by entry count (1000) and by cumulative serialized size (4 MB), because `vm.dump` copies sandbox values onto the host heap, which the QuickJS memory limit does not bound. The size charge came from `JSON.stringify`, and when that threw the entry was charged zero bytes and retained anyway. A top-level `BigInt` is the value that reaches the host in that state — it survives `vm.dump` intact but has no JSON form, and QuickJS will allocate one of a million bits — so a script could park up to 1000 such values, tens of megabytes, that the byte budget never saw. (An object the VM cannot serialize never got that far: `vm.dump` already flattens it to the string `"[object Object]"`.)

  The bridge now refuses to retain what it cannot size. When sizing an entry fails, each argument is sized on its own: arguments that serialize are kept untouched, and only those that do not are replaced by bounded text, charged at exactly the length of that text. Retained memory is therefore always what the budget can see. Serializable logs are sized and capped exactly as before.

  **Embedder-visible:** `LogEntry.args` no longer contains `BigInt` values. A small BigInt is retained as its literal text (`42n`), a very large one as `[BigInt too large to retain]`; other arguments on the same line are unaffected, so the log still shows which script logged what. The failure is reported to the host console once per sandbox context — not once per entry, since the trigger is script-supplied.

- [#2118](https://github.com/LTplus-AG/ifc-lite/pull/2118) [`b47928f`](https://github.com/LTplus-AG/ifc-lite/commit/b47928f9c684413a8762330320c6ebaf02ffbbeb) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Make the captured-log byte budget an actual ceiling.

  The bridge caps captured console output by cumulative serialized size (4 MB), because `vm.dump` copies sandbox values onto the host heap, which the QuickJS memory limit does not bound. The check ran _before_ an entry was sized: it compared the running total against the budget, then retained the entry unconditionally, so a single oversized argument (e.g. one `console.log` of a 40 MB string) was retained in full — the check only caught up on the next call, by which point the overshoot was already on the host heap and bounded only by whatever the script chose to log.

  The check now runs against the entry about to be added, before it is retained: an entry that would push the cumulative total over the 4 MB budget is refused and replaced by the truncation marker instead of being kept. This is a deliberate behavior change — a script logging one very large payload now sees truncation on that call rather than after it, and the existing boundary test's expectations moved accordingly (three full 1 MB entries plus a marker, not four).

  The entry-count cap (1000 entries) is unchanged: it increments by exactly one per call, so its overshoot was already bounded to a single entry and does not have the same unbounded-overshoot shape.

- [#2103](https://github.com/LTplus-AG/ifc-lite/pull/2103) [`d1d82aa`](https://github.com/LTplus-AG/ifc-lite/commit/d1d82aae99386505917a68551f033299ed8b4924) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Reset the captured-log budget on every `eval()`, so one log-heavy script no longer silences every later script on the same sandbox.

  The bridge caps captured console output twice — by entry count (1000) and by cumulative serialized size (4 MB) — because `vm.dump` copies sandbox values onto the host heap, which the QuickJS memory limit does not bound. `eval()` clears the log buffer in place at the start of every run and hands each result its own copy, so the caps bound one run's output; but `totalBytes` and the `truncated` latch were closed over at construction and never reset. Once a script tripped either cap, `truncated` stayed `true` for the life of the sandbox and the console handlers returned immediately, so every subsequent `eval()` on that sandbox produced **no log entries at all** — not even the truncation marker, which is pushed only on the run that trips the cap.

  This affects embedders that reuse a sandbox across evals, which is the normal path for two of them: `bim.sandbox.eval()` keeps one `activeSandbox` alive across calls, and the extension host holds one sandbox per activated extension and re-enters it for every command and exporter invocation. (The viewer's script editor creates a fresh sandbox per run and was never affected.) The observable symptom was a script whose `console.log` calls appeared not to fire, with nothing to indicate the limit belonged to an earlier run.

  `buildConsole` now owns the reset: it returns a `resetLogs()` that empties the buffer _and_ zeroes both counters, and `eval()` calls only that instead of clearing the array itself — the two can no longer drift apart. A single script that genuinely exceeds either cap is truncated exactly as before.

  **Embedder-visible:** captured output is now bounded per eval rather than per sandbox, so a long-lived sandbox can hand back up to 4 MB of logs per run instead of 4 MB in total. Embedders that retain every `ScriptResult` across many runs hold correspondingly more. `buildBridge()`, exported for advanced embedders, gains a `resetLogs` property on its return value; existing callers are unaffected.

- [#2078](https://github.com/LTplus-AG/ifc-lite/pull/2078) [`1303515`](https://github.com/LTplus-AG/ifc-lite/commit/1303515b8aa87cd6e8215ecf88fdf5a406b545d8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Report a script that hands back a rejected promise as a failure instead of a successful run ([#2077](https://github.com/LTplus-AG/ifc-lite/issues/2077)).

  The extension host wraps an entry file as `return activate(ctx)`, so when the entry is `async` the eval result IS the promise. A throw after its first `await` settles that promise as _rejected_ without ever touching `result.error` — the main body succeeded, so `eval()` reported success and `vm.dump` rendered the rejection as ordinary data (`{ type: 'rejected', error: … }`) in `ScriptResult.value`. A script whose async entry point threw therefore looked like a clean pass.

  Draining the job queue cannot close this: `executePendingJobs()` documents that it does not return errors thrown inside `async` functions or rejected promises — QuickJS captures those in the promise itself — so the promise's own state is the only signal. After draining, the sandbox now reads that state and raises the same `ScriptError` (with the rejection reason as the message, plus logs and `durationMs`) the main-body error path already raises, freeing the settled-value and rejection handles on every exit so teardown stays clean.

  The check runs _after_ the interrupt flag added for the CPU-timeout case, so a job cut short by the deadline still reports as `interrupted` rather than as a generic rejection. Scripts whose promises fulfil, and scripts that return a non-promise value, are unaffected and still report success with the same value.

  **Behaviour change for embedders.** An `eval()` that previously _resolved_ — carrying the rejection as data in `value` — now throws a `ScriptError`. Code that relied on it resolving, and so caught nothing, will start seeing that error propagate. That is the point of the fix, but it lands on a patch bump, so it is worth knowing before upgrading.

  Not covered: a rejection in a promise the script never hands back (`run(); 'started'`) remains invisible — quickjs-emscripten 0.32 exposes no host promise-rejection tracker (`RuntimeOptions.promiseRejectionHandler` is unimplemented), so there is no handle to inspect.

- [#2095](https://github.com/LTplus-AG/ifc-lite/pull/2095) [`e03d879`](https://github.com/LTplus-AG/ifc-lite/commit/e03d879a96ba9a5818a7264d713237833e201ba3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop a caught `ScriptError`'s `logs` from being emptied by the next `eval()` ([#2092](https://github.com/LTplus-AG/ifc-lite/issues/2092)).

  `ScriptError` stored the constructor's `logs` argument by reference, and every `ScriptError` is constructed with the sandbox's single log buffer — the same array `Sandbox.eval()` clears in place (`this.logs.length = 0`) at the start of each run. An embedder that caught an error, kept it for a retry or a report, and then ran another script found the error's logs empty, after having already inspected them. `ScriptError` now copies the array at construction, so a caught error keeps the console output of the run that failed for as long as the error is held.

  Only the error path was affected: the success path already returned `logs: [...this.logs]`, and the two are now consistent. Sandboxes that never retain an error across evals see no change.

- [#2080](https://github.com/LTplus-AG/ifc-lite/pull/2080) [`a2787fa`](https://github.com/LTplus-AG/ifc-lite/commit/a2787fab292e50d60ed0081fd3d458e7555c5cb2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Make the swallowed failures in the sandbox's transpile and console paths report their cause.

  `getEsbuild()` swallowed both the `esbuild.wasm?url` asset resolution and the `esbuild.initialize()` call. The first silently swaps a bundled asset for a `unpkg.com` network fetch — a change of behaviour a host embedding the sandbox has no other way to notice — and the second is the only place that still holds the reason esbuild is unavailable, which the caller's existing "using fallback transpiler" warning does not carry. Both now `console.warn` with the error; the fallback still happens exactly as before. The outer `transpileTypeScript` catch now passes its error to the warning it was already emitting.

  The bridge's per-entry log sizing (`JSON.stringify` against the host memory budget) swallowed serialization failures. A `BigInt` argument reaches it — `console.log(1n)` survives `vm.dump` but not `JSON.stringify` — and the entry was then silently charged zero bytes. It now warns, but at most once per sandbox context: the trigger is script-supplied, so a per-entry warning would let `for(;;) console.log(1n)` flood the host console. The entry is still captured and still charged zero, so the log output itself is unchanged. Covered by `bridge-console.test.ts`.

  No control flow changed at any of these sites — every fallback still falls back and every swallow still swallows, it just says so.

- Updated dependencies [[`6cbf69a`](https://github.com/LTplus-AG/ifc-lite/commit/6cbf69acb2163ab671c41df36878f4d4e490e244)]:
  - @ifc-lite/sdk@2.0.2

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

- Updated dependencies [[`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`8f139a8`](https://github.com/LTplus-AG/ifc-lite/commit/8f139a8ef44235b68c2f97c032419fa586111b62)]:
  - @ifc-lite/sdk@2.0.0

## 1.16.4

### Patch Changes

- [#1918](https://github.com/LTplus-AG/ifc-lite/pull/1918) [`d7065f9`](https://github.com/LTplus-AG/ifc-lite/commit/d7065f9bd08cd12d8b17c9f11f0adcd38e0ee1f3) Thanks [@louistrue](https://github.com/louistrue)! - Fix `sandbox.dispose()` aborting the whole QuickJS WASM module when a `bim.*` result could not be marshalled. Handles created through a QuickJS context are unmanaged lifetimes — `context.dispose()` does not free them — so a container handle orphaned by a mid-marshal exception (a throwing getter, a revoked `Proxy`, any host error raised while a result was being converted) kept a JSObject on the runtime's GC list and made `JS_FreeRuntime` assert `list_empty(&rt->gc_obj_list)`. Emscripten then `abort()`ed, leaving the sandbox unusable until a page reload. The bridge now owns every handle it creates across throws (`marshalValue`, namespace registration, the `bim` and `console` globals), and the disposable result of `executePendingJobs()` is freed instead of dropped. Script errors surface unchanged; only the abort is gone.

- Updated dependencies []:
  - @ifc-lite/sdk@1.21.3

## 1.16.3

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a)]:
  - @ifc-lite/sdk@1.21.2

## 1.16.2

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/sdk@1.21.1

## 1.16.1

### Patch Changes

- [#1548](https://github.com/LTplus-AG/ifc-lite/pull/1548) [`ec89d3f`](https://github.com/LTplus-AG/ifc-lite/commit/ec89d3f871f54b58fbfe32915ac6304505de1174) Thanks [@louistrue](https://github.com/louistrue)! - Fix `naiveTypeStrip` mangling namespace imports on the esbuild-free fallback path. The `as`-cast removal regex only protected the `import { Foo as Bar }` alias form, so `import * as utils from 'x'` was rewritten to the invalid `import * from 'x'`, which then survived module-syntax stripping and reached QuickJS verbatim. The negative lookbehind now also excludes `* as name`, so namespace imports are stripped correctly.

## 1.16.0

### Minor Changes

- [#1152](https://github.com/LTplus-AG/ifc-lite/pull/1152) [`ca8a856`](https://github.com/LTplus-AG/ifc-lite/commit/ca8a856308e5a6df1bb84d0c28f0c1e5059da19a) Thanks [@louistrue](https://github.com/louistrue)! - Add `bim.query.matchingActiveFilter()` — returns the entities matching the host's active advanced filter (or `null` when no filter is set). Backed by a new `QueryBackendMethods.entitiesMatchingActiveFilter()`. Lets scripted exports (e.g. the CSV quantity take-off) honour the current filtered view instead of always exporting the whole model (issue [#1107](https://github.com/LTplus-AG/ifc-lite/issues/1107)).

### Patch Changes

- Updated dependencies [[`ca8a856`](https://github.com/LTplus-AG/ifc-lite/commit/ca8a856308e5a6df1bb84d0c28f0c1e5059da19a)]:
  - @ifc-lite/sdk@1.19.0

## 1.15.2

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/sdk@1.18.1

## 1.15.1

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
  - @ifc-lite/sdk@1.17.1

## 1.15.0

### Minor Changes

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

- Updated dependencies [[`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742)]:
  - @ifc-lite/sdk@1.15.0

## 1.14.6

### Patch Changes

- [#513](https://github.com/louistrue/ifc-lite/pull/513) [`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162) Thanks [@louistrue](https://github.com/louistrue)! - Add CesiumJS 3D Tiles integration with synchronized camera controls, and expose renderer camera state for external consumers.

## 1.14.5

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/sdk@1.14.6

## 1.14.4

### Patch Changes

- [#392](https://github.com/louistrue/ifc-lite/pull/392) [`6cbcf90`](https://github.com/louistrue/ifc-lite/commit/6cbcf904c99b17e4095424ba087c903fb4c82061) Thanks [@louistrue](https://github.com/louistrue)! - Fix "Invalid string length" error when exporting large merged IFC models by using chunked Uint8Array assembly instead of string concatenation. Add async export methods with progress callbacks to StepExporter and MergedExporter. ExportDialog now shows a progress bar with phase indicator and entity counts during export, matching the BulkPropertyEditor feedback pattern.

## 1.14.3

### Patch Changes

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Add `addIfcGableRoof`, `addIfcWallDoor`, and `addIfcWallWindow` to the creation API and expose them through the sandbox bridge.

  Add richer IFC-aware query access in the sandbox for selection, containment, spatial paths, storeys, and single property/quantity lookups.

  Harden geometry generation guidance and validation so scripts use the correct roof and wall-hosted opening helpers, and improve prompt context around hierarchy, selection, and storey structure for multi-level generation.

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Fix sandbox creator/session isolation, sandbox lifecycle races, and geometry crash recovery messaging.

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Expose uploaded chat attachments to sandbox scripts through `bim.files.*`, teach the LLM prompt to reuse those files instead of `fetch()`, and add first-class root attribute mutation support for script/export workflows.

- Updated dependencies [[`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0), [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0), [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0), [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0)]:
  - @ifc-lite/sdk@1.14.3

## 1.14.2

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/sdk@1.14.2

## 1.14.1

### Patch Changes

- [#283](https://github.com/louistrue/ifc-lite/pull/283) [`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607) Thanks [@louistrue](https://github.com/louistrue)! - fix: support large IFC files (700MB+) in geometry streaming

  - Add error handling to `collectInstancedGeometryStreaming()` to prevent infinite hang when WASM fails
  - Add adaptive batch sizing for large files in `processInstancedStreaming()`
  - Add 0-result detection warnings when WASM returns no geometry
  - Replace `content.clone()` with `Option::take()` in all async WASM methods to halve peak memory usage

- Updated dependencies []:
  - @ifc-lite/sdk@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies [[`060eced`](https://github.com/louistrue/ifc-lite/commit/060eced467e67f249822ce0303686083a2d9199c), [`7b81970`](https://github.com/louistrue/ifc-lite/commit/7b81970ea12ba0416651315963c7c6db924657a3)]:
  - @ifc-lite/sdk@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/sdk@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/sdk@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/sdk@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/sdk@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/sdk@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/sdk@1.10.0

## 1.9.0

### Minor Changes

- [#227](https://github.com/louistrue/ifc-lite/pull/227) [`67c0064`](https://github.com/louistrue/ifc-lite/commit/67c00640a0ca344337e5e79d80888d329df9130d) Thanks [@louistrue](https://github.com/louistrue)! - Add scripting platform with sandboxed TypeScript execution and full BIM SDK.

  New packages:

  - `@ifc-lite/sandbox` — sandboxed script runner that transpiles and executes user TypeScript in a Web Worker with BIM globals (`bim.query`, `bim.select`, `bim.viewer`, etc.) isolated from the host page.
  - `@ifc-lite/sdk` — BIM SDK defining the full host↔sandbox message protocol and all namespaces: `query`, `mutate`, `viewer`, `spatial`, `export`, `lens`, `bcf`, `ids`, `drawing`, `list`, `events`.

  New viewer features:

  - **Command Palette** — `Cmd/Ctrl+K` fuzzy-search launcher for viewer actions and scripts.
  - **Script Panel** — full-screen code editor (CodeMirror) with run/stop controls, output log, and CSV download.
  - **6 built-in script templates** — quantity takeoff, fire-safety check, MEP equipment schedule, envelope check, space validation, federation compare.
  - **Recent files** — persisted list of previously opened IFC files.

### Patch Changes

- Updated dependencies [[`67c0064`](https://github.com/louistrue/ifc-lite/commit/67c00640a0ca344337e5e79d80888d329df9130d), [`67c0064`](https://github.com/louistrue/ifc-lite/commit/67c00640a0ca344337e5e79d80888d329df9130d)]:
  - @ifc-lite/sdk@1.9.0
