# @ifc-lite/mcp

## 0.47.0

### Minor Changes

- [#16213](https://github.com/LTplus-AG/ifc-lite/pull/16213) [`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160) Thanks [@louistrue](https://github.com/louistrue)! - Report unreadable IDS inputs and unverifiable bounds as not-evaluated instead of silently passing prohibiting rules:
  
  - `@ifc-lite/ids`: fail closed on unverifiable numeric or unparseable restriction bounds before applying `prohibited` inversion, preserve source STEP reference and unit-context evidence through applicability and requirement evaluation (including nested complex members and type-inherited sets), and expose optional `SpecificationResult.notEvaluated` and `IDSValidationSummary.notEvaluatedSpecifications` while keeping fail-closed `status: 'fail'` compatibility and definite-failure precedence.
  - `@ifc-lite/cli`: exit with code `2` from `ids` when no specification genuinely failed and at least one could not be evaluated, surface unreadable-input details, and report unknown IFC entity or standard property warnings.
  - `@ifc-lite/mcp`: include `notEvaluatedSpecifications` and IDS structure warnings in `ids_validate` results, and honor cancellation signals during validation.
  - `@ifc-lite/bcf`: emit dedicated "could not be checked" topics for incomplete IDS specifications while emitting failure topics only for proven violations when both occur.

- [#16272](https://github.com/LTplus-AG/ifc-lite/pull/16272) [`2806c1e`](https://github.com/LTplus-AG/ifc-lite/commit/2806c1eab62dcb48fad1d3aa81f3b6d189c77a2e) Thanks [@louistrue](https://github.com/louistrue)! - Improve MCP diagnostics reporting, audit geometry coverage, and tool input contracts:
  
  - `model_diagnose_geometry`: surface aggregate `totalCsgFailures` and `failuresByReason` ahead of filtered `worstHosts` counts in both text and structured output, and distinguish a verified completed pass with an omitted report from unavailable or failed diagnostics.
  - `model_audit`: explicitly report geometry coverage in text and structured output (noting when geometry was unchecked and pointing to `model_diagnose_geometry`, or surfacing cached geometry diagnostics from the current source revision).
  - `geometry_get` and `raycast`: hide these unavailable tools from `tools/list` and the server manifest until the mesh/ray geometry pipeline is available (nothing working today is lost; direct calls still return `UNSUPPORTED_OPERATION`), and remove obsolete `planned for v0.2` guidance.
  - `ids_read`, `check_rules`, and `model_load`: enforce and document source requirements (`ids_xml`/`ids_path`, `rules_json`/`rules_path`) with inline-over-path precedence while keeping root schema compatibility, include a valid version 1 `.rules.json` example in `check_rules`, distinguish `ids_read`/`ids_validate`/`check_rules`, document `model_load` working-directory resolution, allowed paths, and supported formats, and reject empty `file_path` via `minLength: 1`.

- [#16215](https://github.com/LTplus-AG/ifc-lite/pull/16215) [`c2a17f4`](https://github.com/LTplus-AG/ifc-lite/commit/c2a17f4048db8e46c511d3e836a6dec72e4d8c9a) Thanks [@louistrue](https://github.com/louistrue)! - Validate `entity_create` entity classes and positional STEP attributes against the loaded model's active IFC schema before mutating the overlay, and serialize schema-declared STEP `BINARY` slots as ISO 10303-21 binary literals.
  
  **Behavior changes:**
  - `entity_create` now refuses invalid inputs that it previously accepted (plain un-dotted enum strings such as `"DIFFERENCE"` or `"AREA"`, surplus positional arguments, omitted mandatory attributes, `"*"` on non-derived attributes, non-positive lengths/radii, malformed or unbalanced-quote `BINARY` literals, wrong 1D/2D list shapes such as non-3D rows in `IfcCartesianPointList3D`, unresolved or wrong-type `#N` references and `SELECT` members, ambiguous bare scalars, and unsupported aggregate-valued `SELECT` members such as `IfcComplexNumber`).
  - Unknown IFC classes (e.g. `IfcWallx`), classes absent from the active model schema, and abstract supertypes in that schema now return `INVALID_INPUT` instead of `INTERNAL_ERROR`.
  - Validated `[typeName, value]` tuples and explicit `IFCTYPE(...)` tokens in `SELECT` slots are normalized to `{ typed: { type, value } }` before staging (preserving exact integer digits beyond `Number.MAX_SAFE_INTEGER`) so accepted values survive `model_save` intact instead of exporting as `$`.
  - `@ifc-lite/export` now serializes `BINARY` / `IfcBinary` attribute slots (such as `IfcPixelTexture.Pixel` and `IfcBlobTexture.RasterCode`) and typed `IfcBinary` markers as ISO 10303-21 double-quoted binary literals (`"0FF"`) rather than single-quoted STEP strings.
  - `@ifc-lite/create`'s STEP record reader now preserves ISO 10303-21 `BINARY` literals (bare, in lists, and typed `IFCBINARY(...)`) when copying records.

### Patch Changes

- [#16232](https://github.com/LTplus-AG/ifc-lite/pull/16232) [`7e600c7`](https://github.com/LTplus-AG/ifc-lite/commit/7e600c7e4d67e57b628afa44131efac38f79e0e9) Thanks [@louistrue](https://github.com/louistrue)! - LOD1 no longer writes boxes at a guessed size when no project has a usable length unit. Correct the length unit in the IFC file and try again. If some projects have usable units, LOD1 and DemeshSession keep their geometry and report the omission.
  
  Browser exports no longer drop repeated parts. If you pass DemeshSession a processor with instancing enabled, it meshes on the main thread for that export. To keep browser workers available, omit the processor or initialize `new GeometryProcessor({ enableInstancing: false, gpuParametric: false })`. If the processor still sends packed geometry, the session stops before writing an incomplete file.

- [#16263](https://github.com/LTplus-AG/ifc-lite/pull/16263) [`f180c18`](https://github.com/LTplus-AG/ifc-lite/commit/f180c1882d596b499635b803302d13078e8a66ab) Thanks [@louistrue](https://github.com/louistrue)! - Authored text starting with `#` that is not a STEP entity reference (for example a wall named `#Nord`) was dropped when read back from the session overlay, and `model_anonymize` refused storeys whose name started with `#`. The overlay now treats only `#` followed by digits as an entity reference, matching STEP export; in `model_anonymize`, `#` plus digits still selects an express id only, and any other `#`-prefixed storey selector matches an exact storey name (never a name fragment).

- [#16177](https://github.com/LTplus-AG/ifc-lite/pull/16177) [`d640cb6`](https://github.com/LTplus-AG/ifc-lite/commit/d640cb6feeefbc02916a66b8d5b80e0f9f0888e8) Thanks [@louistrue](https://github.com/louistrue)! - With ifcx-param 0.6.1, composing takes less time and memory when many nodes inherit the same attributes. Results, errors and limits are the same as in 0.6.0.

- [#16263](https://github.com/LTplus-AG/ifc-lite/pull/16263) [`f180c18`](https://github.com/LTplus-AG/ifc-lite/commit/f180c1882d596b499635b803302d13078e8a66ab) Thanks [@louistrue](https://github.com/louistrue)! - In sessions of the 2025 MCP protocol generations, HTTP POST requests answered as an event stream (`Accept: text/event-stream`) previously left the response open after writing the final JSON-RPC reply, so clients that read the stream to completion hung and the session could not be reclaimed when idle; disconnecting while a new session was still initializing could leave that session pinned, and an unhandled failure after event-stream headers had been sent appended plain text to the stream. The server now closes the POST stream once its response has been sent (or ends it with a `-32603` JSON-RPC error frame without internal details on an unhandled failure), ends a newly opened session if the client disconnected before headers were sent, keeps active sessions protected until their stream closes without ending draining streams twice on `DELETE` or shutdown, and leaves standalone `GET` event streams open as before.

- [#16190](https://github.com/LTplus-AG/ifc-lite/pull/16190) [`c602d6e`](https://github.com/LTplus-AG/ifc-lite/commit/c602d6e73acb701b47d12f41aa942b416f0c0e0a) Thanks [@louistrue](https://github.com/louistrue)! - `createMCPServer` now passes the supplied `viewer` to tools. For direct `callTool` calls, a validated call that is already cancelled returns `CANCELLED` without starting the handler, and clash calls check cancellation after the geometry engine has started successfully and before meshing. While a handler is running, explicit tool errors are preserved, other throws return `CANCELLED` only when the caller signal is aborted and the handler throws the signal's own reason or an `AbortError`, and a successful return stays as returned. Protocol clients still receive no reply to a cancelled request.

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.
- Updated dependencies [[`341dfa0`](https://github.com/LTplus-AG/ifc-lite/commit/341dfa06774d8146c836c8f6e5467cf4d5f4c52f), [`94a5907`](https://github.com/LTplus-AG/ifc-lite/commit/94a5907ee3348eecffb732b94d21baf8c9190959), [`a730f5c`](https://github.com/LTplus-AG/ifc-lite/commit/a730f5c909f7d04fee74762120486e73d1afe9f1), [`355a83e`](https://github.com/LTplus-AG/ifc-lite/commit/355a83eb2a10e01f2dc309fc71aac06aab44556b), [`6445e50`](https://github.com/LTplus-AG/ifc-lite/commit/6445e50363a87033bdcc0735e7b2d2ab01fb01f0), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`1634b9a`](https://github.com/LTplus-AG/ifc-lite/commit/1634b9accf2300f4a035e1a3e8c029a0b7f29106), [`a5e59ff`](https://github.com/LTplus-AG/ifc-lite/commit/a5e59ffb452adb4c67e217b551853d6dc0cd27f0), [`0aef830`](https://github.com/LTplus-AG/ifc-lite/commit/0aef830d0d845a10997649c6129c6f1cdb02597d), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`b6fa3ea`](https://github.com/LTplus-AG/ifc-lite/commit/b6fa3eaf2e3902487a03db5d4676918f170a0538), [`7e600c7`](https://github.com/LTplus-AG/ifc-lite/commit/7e600c7e4d67e57b628afa44131efac38f79e0e9), [`f180c18`](https://github.com/LTplus-AG/ifc-lite/commit/f180c1882d596b499635b803302d13078e8a66ab), [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038), [`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160), [`d640cb6`](https://github.com/LTplus-AG/ifc-lite/commit/d640cb6feeefbc02916a66b8d5b80e0f9f0888e8), [`9750176`](https://github.com/LTplus-AG/ifc-lite/commit/975017682cb7959580816970a2b4cfcb60fb6e65), [`0012ff1`](https://github.com/LTplus-AG/ifc-lite/commit/0012ff130fe9513b84e14bb59d5b5cdeb5dc81c7), [`c2a17f4`](https://github.com/LTplus-AG/ifc-lite/commit/c2a17f4048db8e46c511d3e836a6dec72e4d8c9a), [`03a906c`](https://github.com/LTplus-AG/ifc-lite/commit/03a906cd9917ddb6e571dced8074c9df5ee00d0f), [`ff2bfaf`](https://github.com/LTplus-AG/ifc-lite/commit/ff2bfaf3e76584997826a5c6ee2837ce923bb5b3), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8), [`d640cb6`](https://github.com/LTplus-AG/ifc-lite/commit/d640cb6feeefbc02916a66b8d5b80e0f9f0888e8), [`b042ee7`](https://github.com/LTplus-AG/ifc-lite/commit/b042ee7da034374f677c896a5034a99fc1a442bb), [`10de019`](https://github.com/LTplus-AG/ifc-lite/commit/10de019dbaa44b74035e31f4f02defeb8f821b8a), [`5be7952`](https://github.com/LTplus-AG/ifc-lite/commit/5be7952e7bf8df7db4c2d25e6b153b2b3c1616fb), [`fa7e86f`](https://github.com/LTplus-AG/ifc-lite/commit/fa7e86ff30524bebac14e32f75b2102733bc039c), [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb), [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6), [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2), [`10e2113`](https://github.com/LTplus-AG/ifc-lite/commit/10e2113c512d6184c9a0e282568fa182b28ced54), [`3f26f1c`](https://github.com/LTplus-AG/ifc-lite/commit/3f26f1c8dce23ed20eada24c9e7afa4c9b1e1057), [`6fa9bc4`](https://github.com/LTplus-AG/ifc-lite/commit/6fa9bc4fad2718014ccec25a6fa171c7ed0af4e9), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05), [`fb2ec73`](https://github.com/LTplus-AG/ifc-lite/commit/fb2ec736371ba368f05678897d53ae5308f03d99)]:
  - @ifc-lite/parser@11.10.1
  - @ifc-lite/bcf@6.3.0
  - @ifc-lite/wasm@20.1.1
  - @ifc-lite/geometry@12.2.0
  - @ifc-lite/ifcx@8.0.2
  - @ifc-lite/create@12.0.1
  - @ifc-lite/mutations@8.0.1
  - @ifc-lite/sdk@16.0.1
  - @ifc-lite/export@13.0.1
  - @ifc-lite/ids@5.2.0
  - @ifc-lite/cache@3.9.6
  - @ifc-lite/ids-authoring@0.4.11
  - @ifc-lite/query@3.1.3
  - @ifc-lite/viewer-core@0.3.10
  - @ifc-lite/param-runtime@0.7.0
  - @ifc-lite/rules@0.11.1
  - @ifc-lite/diff@0.13.23

## 0.46.1

### Patch Changes

- [#16066](https://github.com/LTplus-AG/ifc-lite/pull/16066) [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09) Thanks [@louistrue](https://github.com/louistrue)! - Temperatures in degrees Celsius are now compared in kelvin with their zero point. 20 °C and 293.15 K count as the same temperature in the model comparison of the viewer, the CLI and the MCP server, and 20 °C no longer counts as 20 K. The same holds for rules that compare in SI, for rules that compare two temperatures, and for a temperature limit written to IDS, also in degrees Fahrenheit. Degrees Celsius with an SI prefix get their zero point too, also in IDS checks, in the IFC5 export and in the display units of the viewer. Values per degree, such as a thermal transmittance, are unchanged.

- [#16093](https://github.com/LTplus-AG/ifc-lite/pull/16093) [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b) Thanks [@louistrue](https://github.com/louistrue)! - A save says so when a deleted `IfcProject` leaves its contents behind in another length unit ([#16082](https://github.com/LTplus-AG/ifc-lite/issues/16082)).
  
  - Deleting an `IfcProject` keeps its elements and its map conversion in the file. Readers then take their numbers in the length unit of a project that is left, so between metres and millimetres they are 1000 times too large or too small. Both STEP exporters now warn, with the deleted project, both units, the number of elements and the factor. The viewer shows the warning in every language, and the SDK, the CLI and the MCP server report it like the other warnings of a save.
  - The new warning codes of `@ifc-lite/export` are `deletedProjectElements` and `deletedProjectMap`, and `deletedProjectUnknownUnit` and `deletedProjectMapUnknownUnit` where a unit cannot be read.
  - The written file is the same as before. There is no warning if the units are equal or nothing of the project is left.
  - `@ifc-lite/parser` exports `projectLengthUnitScale` and `propertySetOwnerProject`.

- [#16076](https://github.com/LTplus-AG/ifc-lite/pull/16076) [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8) Thanks [@louistrue](https://github.com/louistrue)! - The model comparison no longer reads small values as 0. An expansion coefficient of 1.2e-5 and one of 2.4e-5 counted as the same, and so did two very small areas. Small values below 0.1 (in SI units) are now compared with 4 significant digits, so more small differences can appear. A length below 1e-6 m still counts as 0, and so do an area, volume, angle or temperature below 1e-9 in SI and a number without a unit below 1e-15, because such a value can come out of computing. Any other value is 0 only when it is exactly 0. From 0.1 upwards values are compared with 4 decimals as before; only a value exactly halfway between two of them can now be rounded the other way.
  
  The viewer's details of a change compare the same values: there, two small values that differ get a row, and the two sides of a row never read the same. An attribute with a number, such as the height of a door, no longer gets a row that reads `-0 -> 0` when it only differs from 0 by noise.
  
  `roundToScale` takes the unit type as an optional second argument. Fingerprints that were stored outside ifc-lite have to be built again before they are compared with new ones.
- Updated dependencies [[`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`61d92e4`](https://github.com/LTplus-AG/ifc-lite/commit/61d92e4192870b22de658c17cccfa8f0df4faa88), [`71ae2a1`](https://github.com/LTplus-AG/ifc-lite/commit/71ae2a14acd7365e2a4a470e3e63813f273d41c5), [`ca1d2ba`](https://github.com/LTplus-AG/ifc-lite/commit/ca1d2baa8182cd5f5e2584ef13b1afce8a422ab0), [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09), [`3705139`](https://github.com/LTplus-AG/ifc-lite/commit/3705139f2165e9c16b9ee1fc78e623692d6afd12), [`ff3329e`](https://github.com/LTplus-AG/ifc-lite/commit/ff3329e0d91341e6779e94ba6caa89d029b65d5f), [`c7af50b`](https://github.com/LTplus-AG/ifc-lite/commit/c7af50b1c7dd58a31ce6430bdbed80c37296da56), [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5), [`2d66614`](https://github.com/LTplus-AG/ifc-lite/commit/2d6661483be51b586cbf62bc76450a07df09fe77), [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87), [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87), [`b07b81c`](https://github.com/LTplus-AG/ifc-lite/commit/b07b81c1ada1c768e4b305f9f9a03915f72caa7b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`1de5762`](https://github.com/LTplus-AG/ifc-lite/commit/1de5762829525e4891f6f00231edcee706040da7), [`9a71542`](https://github.com/LTplus-AG/ifc-lite/commit/9a71542cbc2e358cbcce01bbf5e2bc6da83f35f4), [`e486338`](https://github.com/LTplus-AG/ifc-lite/commit/e4863383b6c854a309ab99531a9daad582258282), [`4276efe`](https://github.com/LTplus-AG/ifc-lite/commit/4276efe2c494131734a7b36cc440b2d6c57fede2), [`82846b8`](https://github.com/LTplus-AG/ifc-lite/commit/82846b80a24a5cfb0a22c89440635627ebecc538), [`4d01c58`](https://github.com/LTplus-AG/ifc-lite/commit/4d01c58028e5e7fa7b3286f188b1cde244ffb8c4), [`dd822ac`](https://github.com/LTplus-AG/ifc-lite/commit/dd822ace61ecd65b0e8d8f108d8c075942d275aa), [`5015ecc`](https://github.com/LTplus-AG/ifc-lite/commit/5015ecc04499bf1bf5e34449221ef511c02d6bcc), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`dba7f5f`](https://github.com/LTplus-AG/ifc-lite/commit/dba7f5ffbb063258bb64cfb411b0c308b97352ee), [`608c05c`](https://github.com/LTplus-AG/ifc-lite/commit/608c05c6b13836d316f04b45daa7919609c1e2c3), [`1c63484`](https://github.com/LTplus-AG/ifc-lite/commit/1c63484344f2651c5b6f1ecc6206e1634bc362a7), [`4a446d8`](https://github.com/LTplus-AG/ifc-lite/commit/4a446d8ed8cb28e8a8566e17a488338c0ab33d6d), [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`5e863a8`](https://github.com/LTplus-AG/ifc-lite/commit/5e863a857b83eee694bfe5718d007104a8105d71), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`53cdabf`](https://github.com/LTplus-AG/ifc-lite/commit/53cdabf78f9a21e202144cfe8a3fe33c8c1f819c), [`47a8f21`](https://github.com/LTplus-AG/ifc-lite/commit/47a8f216071fa422551aedca68606581c1e2e203), [`2b4a0f4`](https://github.com/LTplus-AG/ifc-lite/commit/2b4a0f465ed2d9fda341c3c27d87a70a711e3aaa), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`415fddc`](https://github.com/LTplus-AG/ifc-lite/commit/415fddc1564bcd6cf69e576f22b6f395b848b2ff), [`849fbe2`](https://github.com/LTplus-AG/ifc-lite/commit/849fbe292624097cf249c1fc46986bc80ad50999), [`3609b4e`](https://github.com/LTplus-AG/ifc-lite/commit/3609b4e650a86af5a5cd375f2639f9d9d3c3ee25), [`41e1202`](https://github.com/LTplus-AG/ifc-lite/commit/41e120227c4a8928f7ac9ea76f59c5cf36ed3829), [`98155fe`](https://github.com/LTplus-AG/ifc-lite/commit/98155fea1143a407825c65c7127bb24573e70bf9), [`3f310c6`](https://github.com/LTplus-AG/ifc-lite/commit/3f310c69ac7d00b31ef5343ee2732c79f4009323), [`b8aeffb`](https://github.com/LTplus-AG/ifc-lite/commit/b8aeffba62f855d0def51d4f34913b1dbf8a32df), [`d852a63`](https://github.com/LTplus-AG/ifc-lite/commit/d852a639e3e53cfd4328cc7d26b7c8bf4f87a279), [`9ba5663`](https://github.com/LTplus-AG/ifc-lite/commit/9ba5663ea54b3e36ddd15b89d19d6311099815e2), [`17b699c`](https://github.com/LTplus-AG/ifc-lite/commit/17b699cbd1312cc6d86edf3a1f9ca35fe92e967d), [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`c830733`](https://github.com/LTplus-AG/ifc-lite/commit/c8307334b77b89c53875d63855cbdca5b8bbd469), [`781b19a`](https://github.com/LTplus-AG/ifc-lite/commit/781b19a86b7a17c1fdd585dedd85b51fb5dde15b), [`2c9236a`](https://github.com/LTplus-AG/ifc-lite/commit/2c9236a9a81a3866e8e0a0634fc73dc5d718544a), [`f2cfeec`](https://github.com/LTplus-AG/ifc-lite/commit/f2cfeecac8b43be7319a810cde069a0aea332abc), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`c24b060`](https://github.com/LTplus-AG/ifc-lite/commit/c24b0604d3542818f722e7f42ef3edd8d3bfb255), [`e59763b`](https://github.com/LTplus-AG/ifc-lite/commit/e59763ba6838628d404c892c0112529e5ccdc345), [`af91365`](https://github.com/LTplus-AG/ifc-lite/commit/af913652f18c7f9cc35982d9956d0ff06b566e03), [`3d82582`](https://github.com/LTplus-AG/ifc-lite/commit/3d825823c83f5f37e72de63f01e88202065472d2), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd), [`c75eb81`](https://github.com/LTplus-AG/ifc-lite/commit/c75eb815fb0e10334c5819d3bf12787e968d2d3b), [`7cab5a5`](https://github.com/LTplus-AG/ifc-lite/commit/7cab5a54fcc72268b211605704042ea22d22b633)]:
  - @ifc-lite/rules@0.11.0
  - @ifc-lite/bcf@6.2.4
  - @ifc-lite/geometry@12.1.4
  - @ifc-lite/wasm@20.1.0
  - @ifc-lite/parser@11.10.0
  - @ifc-lite/ids@5.1.4
  - @ifc-lite/export@13.0.0
  - @ifc-lite/create@12.0.0
  - @ifc-lite/sdk@16.0.0
  - @ifc-lite/ifcx@8.0.1
  - @ifc-lite/data@7.6.1
  - @ifc-lite/encoding@2.7.0
  - @ifc-lite/diff@0.13.22
  - @ifc-lite/ids-authoring@0.4.10
  - @ifc-lite/ai@0.2.10
  - @ifc-lite/flow-nodes@0.17.4
  - @ifc-lite/sandbox@4.5.2
  - @ifc-lite/viewer-core@0.3.9
  - @ifc-lite/flow@0.11.2

## 0.46.0

### Minor Changes

- [#15977](https://github.com/LTplus-AG/ifc-lite/pull/15977) [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f) Thanks [@louistrue](https://github.com/louistrue)! - Use ifcx-param 0.6.0 in the CLI, viewer, MCP and geometry runtime. Batch output and evaluated drafts record the effective bake profile. Readers check stored geometry against the project profile and report missing material nodes. Regenerate older language-1.0 bakes from their original inputs before using the product exporter.

- [#15982](https://github.com/LTplus-AG/ifc-lite/pull/15982) [`7a1ab56`](https://github.com/LTplus-AG/ifc-lite/commit/7a1ab56699792dcc05fe06dcd0df5368c0a46abd) Thanks [@louistrue](https://github.com/louistrue)! - Statically register the 46 browser bridge `tab_*` viewer tools (plus `tab_show_ui`) at server startup in `--bridge` mode so MCP clients that do not refresh their tool list after `notifications/tools/list_changed` (such as ChatGPT STDIO) still expose and dispatch them once paired. Calling an unpaired `tab_*` tool returns a `VIEWER_NOT_CONNECTED` error (`Viewer not connected`) until a browser tab connects; paired tool dispatch, permission enforcement, and `notifications/tools/list_changed` notifications are preserved.

### Patch Changes

- Updated dependencies [[`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`681c1d9`](https://github.com/LTplus-AG/ifc-lite/commit/681c1d9dfee260ef6ee95ba1d4fc217bac484ded), [`bbc961c`](https://github.com/LTplus-AG/ifc-lite/commit/bbc961c9b2ae11c5c3bd26504625816a4f5dd482), [`ae521cc`](https://github.com/LTplus-AG/ifc-lite/commit/ae521cc3e6d3dccc21f8e86355d08e8a04bed4e3), [`4465a78`](https://github.com/LTplus-AG/ifc-lite/commit/4465a782a990900207e846e85e3e6fc0537034b4), [`5f329ff`](https://github.com/LTplus-AG/ifc-lite/commit/5f329ff03501563633cae95ba2b8d174260fa4aa), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`8ca0070`](https://github.com/LTplus-AG/ifc-lite/commit/8ca007069c8b9976ce1b06e27bb0009d3995409f), [`1d40742`](https://github.com/LTplus-AG/ifc-lite/commit/1d40742efc4a271bc77aeb7607b497ca86694b3a), [`afe1804`](https://github.com/LTplus-AG/ifc-lite/commit/afe180406a2ec804b0e760c721e2f2840253dc5a), [`1cc973e`](https://github.com/LTplus-AG/ifc-lite/commit/1cc973edee06ffb8c86aadc0dcdbe3c1bb208186), [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f), [`8248ba5`](https://github.com/LTplus-AG/ifc-lite/commit/8248ba51964bafb89c345433abae16a9fd343988)]:
  - @ifc-lite/wasm@20.0.0
  - @ifc-lite/ifcx@8.0.0
  - @ifc-lite/param-runtime@0.6.0
  - @ifc-lite/create@11.1.0
  - @ifc-lite/mutations@8.0.0
  - @ifc-lite/sdk@15.0.0
  - @ifc-lite/export@12.0.1
  - @ifc-lite/parser@11.9.1
  - @ifc-lite/clash@4.0.5
  - @ifc-lite/diff@0.13.21
  - @ifc-lite/geometry@12.1.3
  - @ifc-lite/viewer-core@0.3.8
  - @ifc-lite/collab@0.14.1
  - @ifc-lite/merge@0.5.7
  - @ifc-lite/flow-nodes@0.17.3
  - @ifc-lite/rules@0.10.2
  - @ifc-lite/sandbox@4.5.1
  - @ifc-lite/ids@5.1.3
  - @ifc-lite/ids-authoring@0.4.9

## 0.45.0

### Minor Changes

- [#15900](https://github.com/LTplus-AG/ifc-lite/pull/15900) [`024f3eb`](https://github.com/LTplus-AG/ifc-lite/commit/024f3eb2049ee6dd0de37128beb14d50883025e6) Thanks [@louistrue](https://github.com/louistrue)! - The MCP `param_*` tools can resolve pinned definitions, data packages and meshes in an open IFCX model or a draft layer. Use `model_id` or `draft_id` to select the source. An unresolved pin reports where the tool looked.
  
  `@ifc-lite/ifcx` now exposes embedded documents through the `onEmbeddedDocuments` parse option and the `embeddedDocuments` function for composed scenes.

- [#15912](https://github.com/LTplus-AG/ifc-lite/pull/15912) [`26ea966`](https://github.com/LTplus-AG/ifc-lite/commit/26ea9661ee1c062a6809a5e2d181c3d16d730513) Thanks [@louistrue](https://github.com/louistrue)! - Use `draft_apply_param_ops` to place, move, resize or delete parametric objects in a session draft. The tool applies the entire batch with evaluated geometry or leaves the draft unchanged.
  
  Draft scope checks include edits stored alongside a deletion.
  
  MCP drafts retain schema declarations and imports when reopened. Resetting an input set by the base writes its fallback into the layer or refuses the batch if there is no fallback.

- [#15904](https://github.com/LTplus-AG/ifc-lite/pull/15904) [`cbc56bb`](https://github.com/LTplus-AG/ifc-lite/commit/cbc56bbc07d6cca2a80b18c9abcbff0b83c9bdaf) Thanks [@louistrue](https://github.com/louistrue)! - `create_draft_layer` accepts a readable loaded IFCX model with no unsaved edits as its base. Drafts and review follow-ups resolve recorded ancestors by content ID and refuse incomplete histories.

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

- [#15468](https://github.com/LTplus-AG/ifc-lite/pull/15468) [`4abf916`](https://github.com/LTplus-AG/ifc-lite/commit/4abf91627896de0b0d1c6cf21743f6e12a856fcf) Thanks [@louistrue](https://github.com/louistrue)! - Add Radiance daylight simulation export (`.rad` materials and geometry, CIE clear/overcast/uniform `sky.rad`, per-`IfcSpace` `.pts` workplane sensor grids, and `scene.rif` bundled as a ZIP or directory) across `@ifc-lite/export`, `@ifc-lite/sdk` (`bim.export.radiance`), `@ifc-lite/cli` (`--format radiance`), `@ifc-lite/mcp` (`export_radiance`), and the viewer Energy Model export dialog. Also log in-app edit-baking warnings for HBJSON and DFJSON exports on the CLI backend.

### Patch Changes

- [#15669](https://github.com/LTplus-AG/ifc-lite/pull/15669) [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56) Thanks [@louistrue](https://github.com/louistrue)! - Property and quantity sets whose name ends in a colon keep their name in IFCX snapshots of a shared room, in published viewer edits and in layers drafted over MCP. Before, `Rate` in the set `Cost:` was written like `:Rate` in the set `Cost`, so one value replaced the other. All other names are written as before.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - CLI and MCP content comparisons distinguish 2 m from 2 mm and 2 m² while recognising 2000 mm as 2 m. The parser's scaledPropertyValue accepts an extracted property and its source store to include the dimension in comparisons.

- [#15737](https://github.com/LTplus-AG/ifc-lite/pull/15737) [`431c18a`](https://github.com/LTplus-AG/ifc-lite/commit/431c18a362b4d39cb9b82f8955c29e3d13199ab9) Thanks [@louistrue](https://github.com/louistrue)! - Comparing two versions of a file with several projects now reads each element in the units of its own project. Before, elements of a later project were read in the first project's units, so a width that was only written in another unit was reported as changed, and a real change could be missed. This applies to Compare in the viewer, to `ifc-lite diff --by-content` and `git-diff`, and to the MCP tool `model_diff`. Level markers and storey filters show heights of a later project in its own units too.

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

- [#15869](https://github.com/LTplus-AG/ifc-lite/pull/15869) [`8a8d73f`](https://github.com/LTplus-AG/ifc-lite/commit/8a8d73fd510555e4d62f233ac129867b164c5202) Thanks [@louistrue](https://github.com/louistrue)! - Read fragmented JSON-RPC requests over stdio without repeatedly scanning the unfinished line. Release partial input when the transport closes.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Restore large IFC integers exactly when undoing edits from older snapshots that omitted the previous value type. Incompatible text still causes the entire undo to fail without changing the model.

- [#15817](https://github.com/LTplus-AG/ifc-lite/pull/15817) [`e8e2c7d`](https://github.com/LTplus-AG/ifc-lite/commit/e8e2c7d5c88d611740bddd389e6c308452022b71) Thanks [@louistrue](https://github.com/louistrue)! - Reduce temporary allocations and repeated scans when filtering entities, merging property sets, resolving semantic links, and paging MCP queries.

- [#15557](https://github.com/LTplus-AG/ifc-lite/pull/15557) [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc) Thanks [@louistrue](https://github.com/louistrue)! - Document that `"$"` clears optional attributes in programmatic attribute-editing APIs (`setAttribute`, `SET_ATTRIBUTE`, `entity_set_attribute`, `attribute.set`), refuse a lone `"$"` in viewer name/attribute text inputs, and preserve a file's literal `"$"` across edit and undo.

- [#15744](https://github.com/LTplus-AG/ifc-lite/pull/15744) [`df24f99`](https://github.com/LTplus-AG/ifc-lite/commit/df24f997e1c722a090b1f3b6a4bb5b8bd2d10844) Thanks [@louistrue](https://github.com/louistrue)! - In a file with several projects, moving, turning, resizing, copying, splitting or cutting an element is refused when its project has another length unit than the first project, or one that cannot be read. The same goes for new elements and storeys in such a project, for attaching the top of an element, and for giving an element or a type a material layer set. A plain material can still be assigned. The lengths would otherwise be written in the wrong unit, for example 1 mm instead of 1 m. Files with one project, and projects with the same length unit, are edited as before. `assertElementUnit` is the check itself, for code that writes lengths of its own.
  
  `geometry_bbox` converts the sizes of such elements into the length unit of the file, names that unit in the new field `unit`, and lists the elements whose sizes it cannot convert.

- [#15826](https://github.com/LTplus-AG/ifc-lite/pull/15826) [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce) Thanks [@louistrue](https://github.com/louistrue)! - When a STEP file repeats an express ID, the last record wins. Columnar parsing reports discarded records through `onDiagnostic` and `console.warn`. IDS applicability checks, SDK queries and relationship lookups, and MCP GlobalId lookups now use only the surviving records.
  
  STEP export skips raw source passthrough for repeated IDs, writes each ID once and warns about dropped records. EXPRESS validation checks the last record and still reports `duplicate-id`.

- [#15723](https://github.com/LTplus-AG/ifc-lite/pull/15723) [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440) Thanks [@louistrue](https://github.com/louistrue)! - Read an element in the units of its own project. In a file with several projects, `resolveOwningIfcProjectId` now also finds the project of an opening, of a door or window in it, and of an object or type that is declared to a project, and answers with the earliest project in the file when several are reached. Rules on properties and quantities compare in the units of the element's project, and the MCP volume and area tools convert each element into the unit they report. A later project that declares no length unit is read in the units of the first one, now also in rules, material volumes, model statistics, `bim.model.units()`, `bim.quantities()` and the unit conversion of the CSV export; one whose length unit cannot be read stays unknown. The new `ProjectUnits.withFileUnits` holds that rule. A file with one project is read as before.
- Updated dependencies [[`8d399b4`](https://github.com/LTplus-AG/ifc-lite/commit/8d399b4ee263c9c7bb76988a591fe4dde37a0215), [`ddd8d7c`](https://github.com/LTplus-AG/ifc-lite/commit/ddd8d7c97e7b4892d0952ba89aac7bd5c1fcc337), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`43d3a40`](https://github.com/LTplus-AG/ifc-lite/commit/43d3a402cc5fcbede5732738221a7234c5a180a1), [`bc9125c`](https://github.com/LTplus-AG/ifc-lite/commit/bc9125cefcde552976d88dca51ba8fe281dacb43), [`3d08f7f`](https://github.com/LTplus-AG/ifc-lite/commit/3d08f7f3b390d331e30e8e74a827975491cbdf81), [`0905a74`](https://github.com/LTplus-AG/ifc-lite/commit/0905a741e91fc8969b735627329519dd15413633), [`8cb191f`](https://github.com/LTplus-AG/ifc-lite/commit/8cb191f02c8059cecb31c8b3ff73c4904a95b645), [`d835738`](https://github.com/LTplus-AG/ifc-lite/commit/d835738106d626fdd151690699b2c559efac7afa), [`0ef32f2`](https://github.com/LTplus-AG/ifc-lite/commit/0ef32f220278ab7708e82c0297989ff4c69cb952), [`b61cbd0`](https://github.com/LTplus-AG/ifc-lite/commit/b61cbd0fe907ae734778d44f122642cdd24c6941), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`2e40d9c`](https://github.com/LTplus-AG/ifc-lite/commit/2e40d9c22c82815cccf9afb3a1df7dbc9d78e1cb), [`2676092`](https://github.com/LTplus-AG/ifc-lite/commit/26760924982b8ade68ebab1c2f9fa2b8165f716b), [`acba378`](https://github.com/LTplus-AG/ifc-lite/commit/acba378dd3610d36c85c571f6e7f14467c3a518d), [`b8284a4`](https://github.com/LTplus-AG/ifc-lite/commit/b8284a4240a797c76319142d427375ffa2aab1e8), [`a747f4d`](https://github.com/LTplus-AG/ifc-lite/commit/a747f4da5d7c6298524da1d42b2aeec8d1fe9d4f), [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4ea2e00`](https://github.com/LTplus-AG/ifc-lite/commit/4ea2e00873702dc025b67c4417c332d6c0682e8a), [`2b54c6c`](https://github.com/LTplus-AG/ifc-lite/commit/2b54c6cb5e3fcbeaf1eefae313691c6f9def0538), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`80ad353`](https://github.com/LTplus-AG/ifc-lite/commit/80ad353ac9a21ce2fcb3f45a3e571b03f266ce77), [`e234f03`](https://github.com/LTplus-AG/ifc-lite/commit/e234f031957ae43bd3c67582c812069920262025), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`602015c`](https://github.com/LTplus-AG/ifc-lite/commit/602015cee8f2ee01d5065f5d5788fc534142e10a), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c), [`1e2476c`](https://github.com/LTplus-AG/ifc-lite/commit/1e2476cbc44ca41971d0c0ea72745fe476b04dcc), [`1d882f6`](https://github.com/LTplus-AG/ifc-lite/commit/1d882f6332b1539f134c067e1bfd57ecde013ab1), [`0c5640e`](https://github.com/LTplus-AG/ifc-lite/commit/0c5640e3641873eebe9e8e18f28646b567a4386b), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`76f7732`](https://github.com/LTplus-AG/ifc-lite/commit/76f7732f5f9f6ac408734c05c88c67b9240e7775), [`9d0f943`](https://github.com/LTplus-AG/ifc-lite/commit/9d0f943112a08e7f5de5af95822886ee8b5af071), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`3a74eed`](https://github.com/LTplus-AG/ifc-lite/commit/3a74eedb44e682aa5f5d335bcae23379701eecc7), [`a1142e8`](https://github.com/LTplus-AG/ifc-lite/commit/a1142e8856063e0f6c90592c5633a45e3afbf163), [`458fe95`](https://github.com/LTplus-AG/ifc-lite/commit/458fe95c42743ddaf71d7fcf8088d82fe3c1a374), [`6695389`](https://github.com/LTplus-AG/ifc-lite/commit/6695389e7baae81c10979dbb6303bf947c4ecefd), [`740dce5`](https://github.com/LTplus-AG/ifc-lite/commit/740dce51780374d24c180c9386a598a46f1fe9b6), [`94702e2`](https://github.com/LTplus-AG/ifc-lite/commit/94702e2e45b50a632e91a8cf81521d27f28adc7d), [`c179423`](https://github.com/LTplus-AG/ifc-lite/commit/c1794239a5a0743b3e537de478a089e825f0ba42), [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb), [`27c095b`](https://github.com/LTplus-AG/ifc-lite/commit/27c095b31f76f12fd940ebd7fc9b87fd943d6ffb), [`d3fd6cf`](https://github.com/LTplus-AG/ifc-lite/commit/d3fd6cf8a171b6e632011b9f9b8448aaa3128264), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`3e77566`](https://github.com/LTplus-AG/ifc-lite/commit/3e7756676bb2e6381554985a4203ab9380215a3b), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`c68f392`](https://github.com/LTplus-AG/ifc-lite/commit/c68f392a8b26f8ba6cbfcc1acdcad891e99375db), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`51c33c3`](https://github.com/LTplus-AG/ifc-lite/commit/51c33c37334ab4ad172272e263958d80b8209017), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`58ef165`](https://github.com/LTplus-AG/ifc-lite/commit/58ef16544f60e9087c0c0f8f6816e83a175c0176), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`9d3407c`](https://github.com/LTplus-AG/ifc-lite/commit/9d3407c9050d97641162880bef5e20c43f2b1c94), [`cefcef7`](https://github.com/LTplus-AG/ifc-lite/commit/cefcef7a9abc53562170a967fce9d1296cbc9d9b), [`7db3773`](https://github.com/LTplus-AG/ifc-lite/commit/7db3773cefdbdaebff76fedf9b7170742b4ae3bb), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`56a01ca`](https://github.com/LTplus-AG/ifc-lite/commit/56a01ca2281a9f838264e90c989c20a1ef0e759f), [`af03f23`](https://github.com/LTplus-AG/ifc-lite/commit/af03f239adcbb28ca86c7f7ad0122a0e76297b24), [`659f88e`](https://github.com/LTplus-AG/ifc-lite/commit/659f88edf4078a1004b96ba9b87a070efb24c5bd), [`ffd93a4`](https://github.com/LTplus-AG/ifc-lite/commit/ffd93a4c0b1fb4bfc2eb04a283801a181c6c81c7), [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`9d4ba59`](https://github.com/LTplus-AG/ifc-lite/commit/9d4ba593f84e238d8e4d33c59f45a20434637d2f), [`9f81d86`](https://github.com/LTplus-AG/ifc-lite/commit/9f81d86f701060075cd63cd15426aa8eebeac9d0), [`accd35f`](https://github.com/LTplus-AG/ifc-lite/commit/accd35f2a5e0f7ca97ad8e70e4e937ca0096ce2c), [`d1eabad`](https://github.com/LTplus-AG/ifc-lite/commit/d1eabad7a89585bcf19810f3b8f7399784c95306), [`6c4fe46`](https://github.com/LTplus-AG/ifc-lite/commit/6c4fe46f301ec2f471a2971c93c62f56c1f5b84d), [`ac1c46d`](https://github.com/LTplus-AG/ifc-lite/commit/ac1c46d9b804eb5beba37953d9024b5d9f9f8ebc), [`c1e379c`](https://github.com/LTplus-AG/ifc-lite/commit/c1e379ca5e84d51922c95dcc382cfe2fb321c786), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`c9fe4ec`](https://github.com/LTplus-AG/ifc-lite/commit/c9fe4ec0d0d5634a9a9994cd8bfcc2a0cfd533b4), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`e577ed4`](https://github.com/LTplus-AG/ifc-lite/commit/e577ed49a5d7ddb58ccf320577b25a35f021fc43), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`c20a82a`](https://github.com/LTplus-AG/ifc-lite/commit/c20a82a81b9596dc4535cc7270335ad579671e05), [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`adc7a5e`](https://github.com/LTplus-AG/ifc-lite/commit/adc7a5e82b50d634e6707f220a902441c17778d7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`6de35d2`](https://github.com/LTplus-AG/ifc-lite/commit/6de35d2071aea46d436921b0a55b958d46985542), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`ff0f5c9`](https://github.com/LTplus-AG/ifc-lite/commit/ff0f5c9ad24674833ca060230cb32326d76b0f9c), [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1), [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928), [`ec70aef`](https://github.com/LTplus-AG/ifc-lite/commit/ec70aef9636596560556aaedd080d3356950f459), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`f820040`](https://github.com/LTplus-AG/ifc-lite/commit/f820040bd8eb9fdc3783fad1c1ab529ea6912d34), [`1f93bf9`](https://github.com/LTplus-AG/ifc-lite/commit/1f93bf9c631ce4fbaa805566492b1df609c6a2a7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`e0f84fc`](https://github.com/LTplus-AG/ifc-lite/commit/e0f84fc3fb350affde38dfdf44b328fa88f10753), [`e672bf7`](https://github.com/LTplus-AG/ifc-lite/commit/e672bf705a502b4d084696599599a33aba0a652b), [`024f3eb`](https://github.com/LTplus-AG/ifc-lite/commit/024f3eb2049ee6dd0de37128beb14d50883025e6), [`f3244ee`](https://github.com/LTplus-AG/ifc-lite/commit/f3244eef1d3800999cfe5e9100f47f40bc48bb73), [`112aa12`](https://github.com/LTplus-AG/ifc-lite/commit/112aa12e48555b55c2a87f6ffd7a3569634ff7bb), [`b319422`](https://github.com/LTplus-AG/ifc-lite/commit/b319422ff9f25de390235bb93b48d84967859d70), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`b730b8b`](https://github.com/LTplus-AG/ifc-lite/commit/b730b8b0d5c3e022640754f1706e9b885a7e8096), [`957453a`](https://github.com/LTplus-AG/ifc-lite/commit/957453a1779d2bc1db82e68cc3f283a79943fd44), [`466a34a`](https://github.com/LTplus-AG/ifc-lite/commit/466a34aeba0c57f1c997a4f0953a93dcff85032d), [`aebd696`](https://github.com/LTplus-AG/ifc-lite/commit/aebd69673c3731f08f2338f07729eb5c6748e76b), [`e01c396`](https://github.com/LTplus-AG/ifc-lite/commit/e01c396321e2d91d7264b782bfab9bb72dd04834), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`16225c1`](https://github.com/LTplus-AG/ifc-lite/commit/16225c14df18464f44518bd71e29568f62bc586c), [`f0f98ec`](https://github.com/LTplus-AG/ifc-lite/commit/f0f98ecc128e4a4ce39169180972a730f3520fa8), [`231419c`](https://github.com/LTplus-AG/ifc-lite/commit/231419c929e23abc12f7dcaa51d9ececb46e8e7e), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`b2a9470`](https://github.com/LTplus-AG/ifc-lite/commit/b2a947060ba0460096c82993064d0e2b8fbd2cab), [`4c5d2f2`](https://github.com/LTplus-AG/ifc-lite/commit/4c5d2f2f3ed82b5bc31ac3962e24774eaf78ea37), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e8b4fe`](https://github.com/LTplus-AG/ifc-lite/commit/5e8b4fe06d9c56a3676d82e786f5fa8924ab460d), [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255), [`b34fbe0`](https://github.com/LTplus-AG/ifc-lite/commit/b34fbe0adc63f52ebe09208a06101334ad4af1f3), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f8a1fbc`](https://github.com/LTplus-AG/ifc-lite/commit/f8a1fbcb3aa450120a0fa41e223953378e52301c), [`661aa79`](https://github.com/LTplus-AG/ifc-lite/commit/661aa7923e3dee5bdf05a97f0d4fa90586a1c5b9), [`c3c5a3d`](https://github.com/LTplus-AG/ifc-lite/commit/c3c5a3d4b0e4a47d9a42b31ddd3895cc458264e1), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`08fd0c3`](https://github.com/LTplus-AG/ifc-lite/commit/08fd0c3e5b8e6dbc2864e75c7f4ca22a13022da7), [`d3a2665`](https://github.com/LTplus-AG/ifc-lite/commit/d3a2665aa25f49afc9be585d3c78bcd807401cd7), [`e09e13c`](https://github.com/LTplus-AG/ifc-lite/commit/e09e13cc410ed58fcf11538dc2c42e5ec1b0f552), [`c455f64`](https://github.com/LTplus-AG/ifc-lite/commit/c455f64ee986e270fad83bc8d0326527ddc4360d), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`d4e70a4`](https://github.com/LTplus-AG/ifc-lite/commit/d4e70a48c70bee14841466c2c9fc45f295235af1), [`e8e2c7d`](https://github.com/LTplus-AG/ifc-lite/commit/e8e2c7d5c88d611740bddd389e6c308452022b71), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4abf916`](https://github.com/LTplus-AG/ifc-lite/commit/4abf91627896de0b0d1c6cf21743f6e12a856fcf), [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7), [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9), [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc), [`df24f99`](https://github.com/LTplus-AG/ifc-lite/commit/df24f997e1c722a090b1f3b6a4bb5b8bd2d10844), [`7f80870`](https://github.com/LTplus-AG/ifc-lite/commit/7f808705da01eda6de7e1c4509c49ecb14f62ee4), [`4562b70`](https://github.com/LTplus-AG/ifc-lite/commit/4562b7067f3c4df40362fbf71351948e9fa5dc7a), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`115d3a6`](https://github.com/LTplus-AG/ifc-lite/commit/115d3a6fe4fc874308cdd72172d1672548407760), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`45c174c`](https://github.com/LTplus-AG/ifc-lite/commit/45c174cbaa8011887b2a068e1083bf55421914e0), [`1e42db6`](https://github.com/LTplus-AG/ifc-lite/commit/1e42db6eef35dc95a3188551244d4a05306c7ae7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`2b10da6`](https://github.com/LTplus-AG/ifc-lite/commit/2b10da6a206f1349ebd7b6cf93fabb71f39756cf), [`969600d`](https://github.com/LTplus-AG/ifc-lite/commit/969600d119c6838eb61b6e856bf26cd3b2d7418c), [`36ebc4b`](https://github.com/LTplus-AG/ifc-lite/commit/36ebc4be6102bf0d04b41fc1fbdf2488a8b65c78), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f760319`](https://github.com/LTplus-AG/ifc-lite/commit/f760319c5884a2243123329f1289f6430d3cc3ed), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`47c2a04`](https://github.com/LTplus-AG/ifc-lite/commit/47c2a04d2b9a9abbcdca350e74abc392a1895ffe), [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db), [`600fba9`](https://github.com/LTplus-AG/ifc-lite/commit/600fba97dd9706c37ceddac055f81998c78d2a33), [`a168cfb`](https://github.com/LTplus-AG/ifc-lite/commit/a168cfb9e1b7083db6b322402bfb5e49fb90bf78), [`3d2cb76`](https://github.com/LTplus-AG/ifc-lite/commit/3d2cb76b49a4be60ec66bda65f732f6e7b9d4ad3), [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db), [`4abf804`](https://github.com/LTplus-AG/ifc-lite/commit/4abf8049be202d35d1c9a661f39dba5d07959bd3), [`ffb68df`](https://github.com/LTplus-AG/ifc-lite/commit/ffb68df71f99fb84aabccf61eeb93c41455be835), [`9e6e6ce`](https://github.com/LTplus-AG/ifc-lite/commit/9e6e6cec72502d21a85144671228d5c1177bae56), [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa), [`e04ea80`](https://github.com/LTplus-AG/ifc-lite/commit/e04ea80e82eb846f18d004bb91e720e628f0a51e), [`e52128a`](https://github.com/LTplus-AG/ifc-lite/commit/e52128a3d4ac309ae817cc5bf44f60a416342397), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`1d445ec`](https://github.com/LTplus-AG/ifc-lite/commit/1d445ec839dde1f61bae67ffd69bd0c6d3e71069), [`ce8f7a2`](https://github.com/LTplus-AG/ifc-lite/commit/ce8f7a2bdd938d404e5b516935cd7eeeb3cdacfe), [`6a9b187`](https://github.com/LTplus-AG/ifc-lite/commit/6a9b187f8e41e0ef4ff208b3dcd6b0415e0947b4), [`0ff86ee`](https://github.com/LTplus-AG/ifc-lite/commit/0ff86ee61c480708eb062b753bf34cd69833b357), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`46faa0f`](https://github.com/LTplus-AG/ifc-lite/commit/46faa0f1953de029dc455269f90ad081bbfc1b57), [`6a16d1d`](https://github.com/LTplus-AG/ifc-lite/commit/6a16d1de7bf99102bdbf98e349c64b82f7a7bef0), [`25480b4`](https://github.com/LTplus-AG/ifc-lite/commit/25480b43cb614a95cd06d1d0f633056942642ae8), [`f536402`](https://github.com/LTplus-AG/ifc-lite/commit/f5364020035d89d9ea068fb479110ec631aafb4f), [`5de5bbc`](https://github.com/LTplus-AG/ifc-lite/commit/5de5bbc7ce25995c148bef339e16bb833912434d), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`e0df3cc`](https://github.com/LTplus-AG/ifc-lite/commit/e0df3cc5f359b877100fc4d32dc06ac7d7325ce4), [`789e4f8`](https://github.com/LTplus-AG/ifc-lite/commit/789e4f8ba039e37df249ac693748d3416bc7a728), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`671d9a4`](https://github.com/LTplus-AG/ifc-lite/commit/671d9a4b4d180321fdf04d5c2f0458580904102f), [`285921e`](https://github.com/LTplus-AG/ifc-lite/commit/285921eff886e3127c8454fd0f7ba05c3a680e43), [`75c6dad`](https://github.com/LTplus-AG/ifc-lite/commit/75c6dad9ceb5d2ca213dab0430d8efa4b067f7a2), [`7006a15`](https://github.com/LTplus-AG/ifc-lite/commit/7006a15824369a211440fca5d998f13a6041aec4), [`b1bb697`](https://github.com/LTplus-AG/ifc-lite/commit/b1bb697b12eb949869c508bc1a1b80942ec0d1b6), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`0672451`](https://github.com/LTplus-AG/ifc-lite/commit/06724516d28d5282627a127b6eae535190e26019), [`8258591`](https://github.com/LTplus-AG/ifc-lite/commit/82585918b0ddbb89a49420c973188ecf3ff9b1bf), [`a822ce9`](https://github.com/LTplus-AG/ifc-lite/commit/a822ce95c71c37fcdc615dcb8e0cd326718a08de), [`d2ea5ef`](https://github.com/LTplus-AG/ifc-lite/commit/d2ea5ef9881290029f08809c30e661f63691e223), [`b2b0d37`](https://github.com/LTplus-AG/ifc-lite/commit/b2b0d3789dcd577f9128ab99c7559c308173fc93), [`b90f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/b90f3d3448760e41691335a10a5c21aab4c3688a), [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`1e519b7`](https://github.com/LTplus-AG/ifc-lite/commit/1e519b73eb04006549e034437aab601a177d3be4), [`e1d7173`](https://github.com/LTplus-AG/ifc-lite/commit/e1d71734ab2f5475c0ce0406df3c90fecd466803), [`ada8dc3`](https://github.com/LTplus-AG/ifc-lite/commit/ada8dc35db4ea9910fc6edc4ce777f0826d6d0b0), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/wasm@19.2.0
  - @ifc-lite/mutations@7.0.0
  - @ifc-lite/export@12.0.0
  - @ifc-lite/viewer-core@0.3.7
  - @ifc-lite/sdk@14.0.0
  - @ifc-lite/bcf@6.2.3
  - @ifc-lite/geometry@12.1.2
  - @ifc-lite/cache@3.9.5
  - @ifc-lite/clash@4.0.4
  - @ifc-lite/collab@0.14.0
  - @ifc-lite/ifcx@7.0.0
  - @ifc-lite/parser@11.9.0
  - @ifc-lite/create@11.0.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/flow-nodes@0.17.2
  - @ifc-lite/flow@0.11.1
  - @ifc-lite/sandbox@4.5.0
  - @ifc-lite/encoding@2.6.1
  - @ifc-lite/ids@5.1.2
  - @ifc-lite/ids-authoring@0.4.8
  - @ifc-lite/rules@0.10.1
  - @ifc-lite/param-runtime@0.5.0
  - @ifc-lite/rhino3dm@0.3.2
  - @ifc-lite/query@3.1.2
  - @ifc-lite/ai@0.2.9
  - @ifc-lite/diff@0.13.20
  - @ifc-lite/extensions@0.14.3
  - @ifc-lite/merge@0.5.6

## 0.44.0

### Minor Changes

- [#15333](https://github.com/LTplus-AG/ifc-lite/pull/15333) [`2f6ea40`](https://github.com/LTplus-AG/ifc-lite/commit/2f6ea40b795a413bb606a71497b477c5200bff07) Thanks [@louistrue](https://github.com/louistrue)! - Add phone-ready USDZ (`.usdz`) export across `@ifc-lite/export`, `@ifc-lite/sdk`, `@ifc-lite/cli`, `@ifc-lite/mcp`, and the viewer's USD export dialog: uncompressed 64-byte-aligned OpenUSD archives with Y-up / centimetres or metres conversion, origin centering (including instanced prototypes while excluding guide meshes), and embedded PNG/JPEG surface textures.

### Patch Changes

- [#15414](https://github.com/LTplus-AG/ifc-lite/pull/15414) [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff) Thanks [@louistrue](https://github.com/louistrue)! - **Note for existing files:** If a file declares a length unit (such as millimetres) without declaring an area or volume unit, any area or volume quantities written into it by an earlier version of ifc-lite were stored in `m²` and `m³` and will now appear far too small (for example, `38.7 m²` read as `38.7 mm²`). Write those quantities again so they are saved in the derived unit.
  
  When an IFC file declares a length unit without declaring an area or volume unit, omitted area and volume units now follow the square and cube of the length unit everywhere (properties panel, room tags, zone volumes and write-back, drawn walls/slabs/beams/roofs, MCP, SDK, and merged-export unit checks, in both TypeScript and Rust), matching lists, `stats`, IDS, rules, and compare ([#14995](https://github.com/LTplus-AG/ifc-lite/issues/14995)).
  
  In copy, Duplicate, array, copy to storeys, and assistant preview, refusing an element in a file whose declared length unit cannot be read (or a shared model with unknown units) now reports the unit refusal instead of claiming the element has no placement to copy from.

- [#15441](https://github.com/LTplus-AG/ifc-lite/pull/15441) [`971a536`](https://github.com/LTplus-AG/ifc-lite/commit/971a53688aeba02cc71a1afaac49874f962b7b2d) Thanks [@louistrue](https://github.com/louistrue)! - Keep export, clash detection and the local viewer tied to the selected model. Report a clear error if its original file is unavailable or replaced.
- Updated dependencies [[`e3b2404`](https://github.com/LTplus-AG/ifc-lite/commit/e3b2404639d113f366da3576e90c21ace5626cbf), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`b6d413a`](https://github.com/LTplus-AG/ifc-lite/commit/b6d413ac6a7c4222abfb74ca6b1f5813276a0f39), [`614de15`](https://github.com/LTplus-AG/ifc-lite/commit/614de15fef6580f1504ecaf301e6be14433326ef), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`6ef634e`](https://github.com/LTplus-AG/ifc-lite/commit/6ef634eae6d44c1caa7d9b2e8cef741e9223cad1), [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120), [`3cfe0c5`](https://github.com/LTplus-AG/ifc-lite/commit/3cfe0c5d96272b089541044d1886e7db72e19f72), [`7939000`](https://github.com/LTplus-AG/ifc-lite/commit/79390005aeda8755556832123dc80c171624e528), [`397d063`](https://github.com/LTplus-AG/ifc-lite/commit/397d0635aa38077159e60a9acbc0c363edc6f722), [`b73e565`](https://github.com/LTplus-AG/ifc-lite/commit/b73e565dd15273311d7926b305fb1bff6511ce42), [`5680b61`](https://github.com/LTplus-AG/ifc-lite/commit/5680b61237effa2792d59e8c5a05fa7e665b3f02), [`400d96e`](https://github.com/LTplus-AG/ifc-lite/commit/400d96e029548655b45eefcc3436763e8a4f794f), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`5d02111`](https://github.com/LTplus-AG/ifc-lite/commit/5d02111ed060c91dda248aaf4d408845c81c5283), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`73ad887`](https://github.com/LTplus-AG/ifc-lite/commit/73ad88775dfc31422df79eabbbcd5a85ace5ed0f), [`db36709`](https://github.com/LTplus-AG/ifc-lite/commit/db3670920185eef734be2366c3db340698a3f1f8), [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d), [`3f08e9b`](https://github.com/LTplus-AG/ifc-lite/commit/3f08e9b26d475aeaa7474b22b94919337e90db95), [`971a536`](https://github.com/LTplus-AG/ifc-lite/commit/971a53688aeba02cc71a1afaac49874f962b7b2d), [`262c7d8`](https://github.com/LTplus-AG/ifc-lite/commit/262c7d8ec57288d7a2058e5d63c3b7822ad31b92), [`2f6ea40`](https://github.com/LTplus-AG/ifc-lite/commit/2f6ea40b795a413bb606a71497b477c5200bff07), [`084ad84`](https://github.com/LTplus-AG/ifc-lite/commit/084ad844fcf94142d7bd1db7fb1278f5df629553)]:
  - @ifc-lite/ifcx@6.2.1
  - @ifc-lite/data@7.5.1
  - @ifc-lite/mutations@6.1.0
  - @ifc-lite/create@10.0.1
  - @ifc-lite/export@11.1.0
  - @ifc-lite/parser@11.8.1
  - @ifc-lite/rules@0.10.0
  - @ifc-lite/query@3.1.1
  - @ifc-lite/sdk@13.3.0
  - @ifc-lite/geometry@12.1.1
  - @ifc-lite/flow-nodes@0.17.1
  - @ifc-lite/wasm@19.1.1
  - @ifc-lite/viewer-core@0.3.6
  - @ifc-lite/ids@5.1.1
  - @ifc-lite/ids-authoring@0.4.7
  - @ifc-lite/diff@0.13.19

## 0.43.0

### Minor Changes

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps the unit of a value it writes again ([#14672](https://github.com/LTplus-AG/ifc-lite/issues/14672)). In a metre project, 30 mm could be saved as `30.` without a unit and read as 30 m.
  
  - Editing one quantity no longer drops the units of the other quantities in its set. A copy or a split piece of an element with an edited set keeps its units too.
  - A unit named in `setProperty`, `setQuantity` or a new set is written, by symbol (`mm`), by name (`MILLIMETRE`) or by its record in the file (`#` and the record number). A unit of the file with that kind and size is reused, otherwise one is added.
  - Quantities of a type object follow the same rules. Before, the export stopped when it could not resolve a unit in such a set. Now such a unit is left out with a warning, so check `stats.warnings` if you relied on the error. One case, in the export guide, still stops it.
  - A value still loses a unit that is unknown, ambiguous, deleted or of another kind, and a quantity its unit when it changes its kind, but the export now says so.
  
  The warnings are in `stats.warnings`, alone in the new `stats.unitWarnings`, and in the warnings of a merged export. `bim.export.ifc()` in `@ifc-lite/sdk` hands them to `onWarnings` too. A sandboxed script finds every export warning in its log, and its host can receive them through the new `onExportWarnings` option of `createSandbox`. The MCP tools that write a file return them as `warnings`. The viewer shows them after an export.
  
  `@ifc-lite/parser` adds `standardUnit`, `readFileUnits`, `findFileUnit` and `unitNameStatesScale`. `extractTypeEntityOwnQuantities` with a view no longer throws for a unit it cannot read; that quantity has `explicitUnitUnresolved`, as in the other readers.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Keep a host element and what it hosts together in two more partial exports.
  
  - The visible-only IFCX export now treats openings, projections and surface features as the IFC export does. An isolated element brings them into the file unless they are hidden themselves, and a hidden element no longer leaves them behind. An opening is still not written itself but named in `stats.leftOutElements`, also when it was selected without its host. A changes-only file is not affected: it has the edited elements and nothing of their hosts or features.
  - The anonymized extract now includes the projections (`IfcRelProjectsElement`) and surface features (`IfcRelAdheresToElement`, IFC4X3) of the selected elements, and the host of a selected feature. Switch them off with `IfcRelProjectsElement: false` and `IfcRelAdheresToElement: false` in `collectRelatedEntities`, with `--no-rel-projects-element` and `--no-rel-adheres-to-element` in `ifc-lite anonymize`, or with `exclude_relationships` in the MCP tool `model_anonymize`. The anonymized export dialog has a switch for each.

### Patch Changes

- [#15172](https://github.com/LTplus-AG/ifc-lite/pull/15172) [`167dde4`](https://github.com/LTplus-AG/ifc-lite/commit/167dde45e1bc9a5565b7ed7d5a0cb8ffa861a9f2) Thanks [@louistrue](https://github.com/louistrue)! - `model_convert` also returns the warnings of the export into the target schema, such as a value that the target requires and the model does not have. Only those of the pending edits were returned ([#15092](https://github.com/LTplus-AG/ifc-lite/issues/15092)).

- [#15140](https://github.com/LTplus-AG/ifc-lite/pull/15140) [`f68601b`](https://github.com/LTplus-AG/ifc-lite/commit/f68601b313734f448a5893c2b06c5a43a44c997a) Thanks [@louistrue](https://github.com/louistrue)! - Deleting only the relationship between an opening and its wall now also deletes the opening, as the Rust writer does.
  
  IFC requires each opening, projection and surface feature to belong to an element, so the file was not valid with the relationship alone gone. The feature now goes with its last `IfcRelVoidsElement`, `IfcRelProjectsElement` or `IfcRelAdheresToElement`, and stays while another element still has it. A door or window in the opening stays where it is. One undo brings everything back, and the viewer takes the feature out of the 3D view and the tree ([#14854](https://github.com/LTplus-AG/ifc-lite/issues/14854)).
  
  Deleting an element that has thousands of such features, such as the markings of a road, no longer takes time that grows with the square of their number. A malformed relationship that names another element, such as a wall, as the opening no longer deletes that element.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Deleting an element now also deletes the projections and surface features attached to it.
  
  An opening already went with its wall, but a projection (`IfcRelProjectsElement`) and a surface feature such as a road marking (`IfcRelAdheresToElement`) stayed in the model without the host that IFC requires. They now go with it, with their own shape and placement, and undo brings them all back. A feature that another element also has stays, which is new for openings too. In a file older than IFC4X3, whose schema has no `IfcRelAdheresToElement`, surface features stay. This covers `bim.store.removeEntity`, the MCP `entity_delete` tool, the CLI and the delete in the viewer, where they also leave the 3D view and the tree ([#14626](https://github.com/LTplus-AG/ifc-lite/issues/14626)).
  
  `@ifc-lite/export/step-records` exports `HOST_FEATURE_RELATIONS`, the relationships that tie such a feature to its host.

- [#15260](https://github.com/LTplus-AG/ifc-lite/pull/15260) [`0491374`](https://github.com/LTplus-AG/ifc-lite/commit/049137406bcbe3d730e03c25bb681b7bd21f0973) Thanks [@louistrue](https://github.com/louistrue)! - Speed up repeated MCP lookups and diagnostics on open models:
  
  - Tool calls that resolve entities by GlobalId (`get_entity`, `get_entities_bulk`, `model_diff`, mutation, bSDD, geometry, viewer, and resource lookups) now build a per-model GlobalId index on first lookup and reuse it on later calls instead of scanning every STEP record, while still applying queued creates, deletes, retypes, and undo.
  - `model_door_topology` and `model_diagnose_geometry` now cache their WASM analysis per loaded model and mutation revision so paging, door detail lookups, route paging, and filtered follow-up calls avoid re-running WASM on an unchanged model.

- [#14637](https://github.com/LTplus-AG/ifc-lite/pull/14637) [`fac36fe`](https://github.com/LTplus-AG/ifc-lite/commit/fac36fe8cccce6c77f1dcddf477e197014d97996) Thanks [@louistrue](https://github.com/louistrue)! - Tools that read a file check it again with the current token. `model_delivery`, `check_rules`, `describe_flow` and the IDS tools check every file they have read right before they return, and `ids_validate` and `check_rules` keep their report for `review_findings` only after that check. `run_flow`, `propose_flow` and `resume_flow` check the flow file right after they have read it. The check is about the file that was opened, also when another one is at its path by then. Tokens without `modelIds` are not affected.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Extracting part of a damaged IFC file (`extract-entities`, `model_extract`) no longer writes relations with references to records that the file does not have. An assembly keeps the parts, and an element the openings, projections and surface features, that are there. An `OwnerHistory` that is missing in the file is written as `$`. IFC2X3 requires one: there the relation gets the `OwnerHistory` of its host, or keeps `$` if the host has none, and a warning says so (`Subset.warnings`, stderr of the CLI, `warnings` of `model_extract`).

- [#15169](https://github.com/LTplus-AG/ifc-lite/pull/15169) [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878) Thanks [@louistrue](https://github.com/louistrue)! - After an edit of a type object's own quantity, the properties card shows the unit that the export writes ([#14775](https://github.com/LTplus-AG/ifc-lite/issues/14775)). It used to say that all quantities of the type were unavailable if the edit named a unit outside the project's unit assignment (by its record number, or a unit only the file defines), an unknown unit, or a unit of another kind, and also if the quantity changed its kind.
  
  - A unit the export cannot write, such as `furlong`, or `mm` on an area, leaves only that quantity without a unit (`explicitUnitUnresolved`). The other quantities stay visible, and calculations leave out that one.
  - After a change of kind without a new unit, the quantity reads in the project's unit, as in the saved file.
  - `bim.typeProperties()` in `@ifc-lite/sdk` now returns the unit of a type's quantity (`explicitUnit`, `explicitUnitSiScale`, `explicitUnitUnresolved`), as `bim.quantities()` does. The JSON output of the CLI (`props`, `query --type-props`) and of the MCP server shows it too.
  
  The card and the saved file now also agree after edits of the unit records, the project's units or the whole set. This changes what the export writes in these cases:
  
  - The project's length unit was renamed or resized in the session, or the project got another unit assignment. An edit that names a unit now gets the unit that has this name at the time of export. Before, `35 SPAN` could be saved in a unit that is now called `HAND`.
  - A unit was turned into another class or added in the session, and two units of the file have the size an edit names. The one that comes first in the file is taken, on the card too. Files whose units were not edited give the same unit as before.
  - A type's set was deleted and made again under the same name. The export stopped with an error, now it writes the new set.
  
  On the card, a set written with `createQuantitySet` shows its new values and units, a set taken off by its `GlobalId` no longer shows, and a deleted unit does not hide the type's quantities once an edit has replaced it. If an edit names the unit the project had before and no record of it is left, the export stops as before, and the card shows that one quantity as unresolved.
  
  A type quantity whose unit has no size in the file itself (`IfcContextDependentUnit`) still makes all quantities of that type unavailable while a session is open.
  
  `@ifc-lite/parser` adds `unitChoices`, which finds the unit a name stands for in a file, with `quantityUnitNeed`, `editedQuantityUnit` and `editsInSets`. The export and the properties card both use them, so they cannot differ.

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - Undoing a property edit restores its type and unit as well as its value ([#14668](https://github.com/LTplus-AG/ifc-lite/issues/14668)). Before, a whole number changed to text and undone was saved as the text `'5'`, a range or list came back as plain text or empty, and an undone deletion could lose its unit.
  
  New in `@ifc-lite/mutations`: `replayPropertyMutation`, `MutablePropertyView.removePropertyMutation`, and the optional record fields `oldFromFile` and `oldValueType`. `setProperty` accepts `null` as the unit to drop one set in the session.
  
  The MCP tool `mutation_undo` can now also undo an edit that changed the type after the overlay was saved and restored.

- [#15293](https://github.com/LTplus-AG/ifc-lite/pull/15293) [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5) Thanks [@louistrue](https://github.com/louistrue)! - A value in an SI unit with a prefix or a name IFC does not define, such as `.BANANA.`, is no longer labelled or converted as if the prefix were missing or the unit not declared. The property and quantity cards show the number from the file without a unit. The totals of a selection leave such a quantity out and report how many elements are affected. The same holds for a derived unit or a conversion factor built on such a unit. A readable unit for the same measure, and a unit without a prefix, work as before. Quantities in any other unit that cannot be read lose the wrong `m`, `m²` or `m³` label too. A map unit whose conversion factor is stated in such a unit no longer counts as resolved. The MCP tools `geometry_volume` and `geometry_area` return `unit: null` then.

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - A project unit that the file declares but that cannot be read is no longer taken for metres, square metres, cubic metres or kilograms. The same goes for an area or volume unit that the file leaves out next to a length unit that cannot be read. A list gives such numbers without a unit. Where its column has a known unit, or a quantity has an unreadable unit of its own, the list shows the number as `3000 ?` and leaves it out of sums, with a notice. A rule with a bound in SI on such a value, and a list condition on a number shown as `3000 ?`, stop with a message that names the value instead of passing or failing on the bare number. A list condition on a number in the project's unit still compares the numbers as the file has them. Comparing two models reports the same number in a known and in an unknown unit as a change, and shows the unit. Material volumes, zone volumes, densities and the totals of `stats` leave such values out and say so. Base quantities of drawn walls, slabs and beams are not written in a unit that is not known. A property that was copied with an element keeps the size of its unit in such rules. The parser adds `fileUnitByName`, `projectUnitSiScale`, `scaledQuantityValue` and `ProjectUnits.isOmitted`, and `quantitySiScale` answers `NaN` in this case.
- Updated dependencies [[`9a6894c`](https://github.com/LTplus-AG/ifc-lite/commit/9a6894c5d801618bd8509c6d2a415d6cd21cecc1), [`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`eb600ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb600ceb1e40fc90aaf8820c160ac1c99dc91066), [`a15b6cb`](https://github.com/LTplus-AG/ifc-lite/commit/a15b6cb4f1ada9a8650c9b21a0c6b12b7eb1ce62), [`3defc16`](https://github.com/LTplus-AG/ifc-lite/commit/3defc16930b8c5e7c453e479391b59a4113c7a7e), [`fce2033`](https://github.com/LTplus-AG/ifc-lite/commit/fce20337a004e60845eca33eae3fae7aaeb73153), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`0318b68`](https://github.com/LTplus-AG/ifc-lite/commit/0318b6889a6d77555740d700b190fbc1e90de893), [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31), [`8f224c9`](https://github.com/LTplus-AG/ifc-lite/commit/8f224c927bee6e777538318f7ea97ffa8fc72df4), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`f68601b`](https://github.com/LTplus-AG/ifc-lite/commit/f68601b313734f448a5893c2b06c5a43a44c997a), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`144e3da`](https://github.com/LTplus-AG/ifc-lite/commit/144e3da5b2460bc0389113fe80050fffa05c7ff6), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`7eac730`](https://github.com/LTplus-AG/ifc-lite/commit/7eac73074eff025c2c90b1cc073f2afde64341bf), [`4ac5bb0`](https://github.com/LTplus-AG/ifc-lite/commit/4ac5bb01bda6775d398ff47dfcc04359cc479e68), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b196318`](https://github.com/LTplus-AG/ifc-lite/commit/b196318f4eefde227a0ce38dbd4be42fb9a5049f), [`e6e00be`](https://github.com/LTplus-AG/ifc-lite/commit/e6e00be9da52d6fd46c55114201a595b0bba5b31), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f), [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`52e9bef`](https://github.com/LTplus-AG/ifc-lite/commit/52e9bef0909b3aa1a58ec54d41a8fc4e71408a69), [`57641a9`](https://github.com/LTplus-AG/ifc-lite/commit/57641a912261435ce9e38e528bc7479b8870b962), [`529aa81`](https://github.com/LTplus-AG/ifc-lite/commit/529aa814367332bf3c1479892e5bbdd18dee6e32), [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b), [`536d9e2`](https://github.com/LTplus-AG/ifc-lite/commit/536d9e2b09d6ad5b509bf7a7edd290e674396cb4), [`137d2c4`](https://github.com/LTplus-AG/ifc-lite/commit/137d2c4c73d24351f67b5921aa9f02845edce7eb), [`7c36e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7c36e6b62b8364b529535c97a406f7e4b176a5fb), [`147b7b1`](https://github.com/LTplus-AG/ifc-lite/commit/147b7b1bc0a2dbf1b5bbc912f8e14bb78d4a583b), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`2221947`](https://github.com/LTplus-AG/ifc-lite/commit/2221947e014c798534558c4c40fe6ed7b8ad1c7e), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`0847da9`](https://github.com/LTplus-AG/ifc-lite/commit/0847da9ac2c863aea6dc478c1e1a784b986daab7), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`d6a0144`](https://github.com/LTplus-AG/ifc-lite/commit/d6a01442799d73da299dafa02b6319a0c0690f11), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`b057848`](https://github.com/LTplus-AG/ifc-lite/commit/b05784870eef53ddbab4a827e88f6f35e98717c7), [`3203f2c`](https://github.com/LTplus-AG/ifc-lite/commit/3203f2c14a696aba24b4a766f2cd384c53b336d7), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`865816a`](https://github.com/LTplus-AG/ifc-lite/commit/865816a51cf0cce2382e4cc6841c639f0c9d38cf), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbdf4fc`](https://github.com/LTplus-AG/ifc-lite/commit/cbdf4fc1fb6e258e37048441b788ec6dd4a5c1f6), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`56bb5ed`](https://github.com/LTplus-AG/ifc-lite/commit/56bb5ed989d262d5ddc771d118588e80532648be), [`3b4e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/3b4e7d92d4cd02eafd33e27eed855c889007fe7b), [`21734a9`](https://github.com/LTplus-AG/ifc-lite/commit/21734a9a2ddfebc429b4b45b344bb4f5ff4d01c3), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`7d03fe1`](https://github.com/LTplus-AG/ifc-lite/commit/7d03fe1415dd7d304dd0618413ef7f04abe1be16), [`0d2cc4c`](https://github.com/LTplus-AG/ifc-lite/commit/0d2cc4cb82f885282005204fe358fb379830d33d), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0), [`9d34c99`](https://github.com/LTplus-AG/ifc-lite/commit/9d34c99a24d8589e94f510526c089a932855a85d), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`48ca409`](https://github.com/LTplus-AG/ifc-lite/commit/48ca4095f4708bd3c4e5c1417140e2b8a30c42fa), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`0c90a20`](https://github.com/LTplus-AG/ifc-lite/commit/0c90a206a3e62735b21632eb83d97a994918745f), [`a7290bc`](https://github.com/LTplus-AG/ifc-lite/commit/a7290bc1fab0e7edcecb4cbc0ff512eac3edb60e), [`868eeb7`](https://github.com/LTplus-AG/ifc-lite/commit/868eeb731cfd602c4ed3b50d3247f1836397f302), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`7bc40b1`](https://github.com/LTplus-AG/ifc-lite/commit/7bc40b1c5d22732aed84fe5d973654e5a8461fc5), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`43dd4c7`](https://github.com/LTplus-AG/ifc-lite/commit/43dd4c70c4b735f1d8003a3031737a51a24acc29), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`9372206`](https://github.com/LTplus-AG/ifc-lite/commit/937220639ed15ddb47c5d13f6bcab53fb400ac80), [`8db63ef`](https://github.com/LTplus-AG/ifc-lite/commit/8db63ef05c3411d1828d6cade51b25302d836ba1), [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`c840877`](https://github.com/LTplus-AG/ifc-lite/commit/c840877bd2897968801e161c0f5c828b703a0221), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ba91ba6`](https://github.com/LTplus-AG/ifc-lite/commit/ba91ba6033565a2fe85ba10b574324039de414b8), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`085123c`](https://github.com/LTplus-AG/ifc-lite/commit/085123c98a1add6dab8f24fc45bf5eef89e6798e), [`085123c`](https://github.com/LTplus-AG/ifc-lite/commit/085123c98a1add6dab8f24fc45bf5eef89e6798e), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`fc8c5b9`](https://github.com/LTplus-AG/ifc-lite/commit/fc8c5b91755af1f8ab0e27bfc76bd9d74aa88009), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`b2fbbb9`](https://github.com/LTplus-AG/ifc-lite/commit/b2fbbb91476b3cd629d129e29355133dc9045878), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`d470be0`](https://github.com/LTplus-AG/ifc-lite/commit/d470be08b2351ad1e5ddd93b40c5a6e417ecfbcb), [`21f862c`](https://github.com/LTplus-AG/ifc-lite/commit/21f862c7ef4e66963bff8c11f8a97b64baa487de), [`af735f2`](https://github.com/LTplus-AG/ifc-lite/commit/af735f246752947fc81b971eecac8bafbe383ffd), [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a), [`0678e1a`](https://github.com/LTplus-AG/ifc-lite/commit/0678e1a4611eb97f3fa516ce07f1b5ebee78543c), [`fac36fe`](https://github.com/LTplus-AG/ifc-lite/commit/fac36fe8cccce6c77f1dcddf477e197014d97996), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`48ca409`](https://github.com/LTplus-AG/ifc-lite/commit/48ca4095f4708bd3c4e5c1417140e2b8a30c42fa), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`f0526e8`](https://github.com/LTplus-AG/ifc-lite/commit/f0526e86d4d225a5b19d576fae776b4fec234c8f), [`2c264ea`](https://github.com/LTplus-AG/ifc-lite/commit/2c264ea4ebc57f12c15b1fc6516b239c5767a10e), [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`3b0854a`](https://github.com/LTplus-AG/ifc-lite/commit/3b0854aab0df4ef5e4962c0d5dea984428ec72ab), [`17d099b`](https://github.com/LTplus-AG/ifc-lite/commit/17d099bd492202262e99eebfdc3c32f9d30e5a4e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`43efe71`](https://github.com/LTplus-AG/ifc-lite/commit/43efe717016e8ff8bcef7ef1aa5a744c9969aae6), [`9815f5e`](https://github.com/LTplus-AG/ifc-lite/commit/9815f5ea70637884205e064a739dab7349719075), [`a5a04ba`](https://github.com/LTplus-AG/ifc-lite/commit/a5a04bab03c9ccbf5ca9b39d5d4069990a8993e3), [`335167a`](https://github.com/LTplus-AG/ifc-lite/commit/335167a3690fbf47868981fa30bd9fdc58f7a660), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`ba7983e`](https://github.com/LTplus-AG/ifc-lite/commit/ba7983e2289d9be35426dd05f8d32fd38a2bd98e), [`16c03bb`](https://github.com/LTplus-AG/ifc-lite/commit/16c03bbe6469228e8827ed43e9e67cd0ca739086), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`f088688`](https://github.com/LTplus-AG/ifc-lite/commit/f088688ca67967c17b632277ecb579c844c01c42), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ba321c7`](https://github.com/LTplus-AG/ifc-lite/commit/ba321c752743bec09856e2580ba3fbd64557a0e7), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`660691c`](https://github.com/LTplus-AG/ifc-lite/commit/660691c7eae62aa37b6aebf006eee7c0fb322b17), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`442f74c`](https://github.com/LTplus-AG/ifc-lite/commit/442f74cf0671a6285ba8a90ca183f2cf5382f350), [`5eadd13`](https://github.com/LTplus-AG/ifc-lite/commit/5eadd1368101e92f0a94975296b94f55f1bfd1bb), [`f7a7189`](https://github.com/LTplus-AG/ifc-lite/commit/f7a7189dadbdeea4989f741cbc19a2639f688ecd), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`8160a2d`](https://github.com/LTplus-AG/ifc-lite/commit/8160a2d80eafbc9e155ac67734747dc65a50e08f), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`f6b417b`](https://github.com/LTplus-AG/ifc-lite/commit/f6b417b99f964b0f6591a092b5245ad38187667a), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a), [`f661f4c`](https://github.com/LTplus-AG/ifc-lite/commit/f661f4c856a08bdde513de960e1bd40855b639c5), [`646bcf0`](https://github.com/LTplus-AG/ifc-lite/commit/646bcf01f3f5a3132d00b87473df4e6ff7479a9f), [`0f48367`](https://github.com/LTplus-AG/ifc-lite/commit/0f48367f2333bb0c291ef5da864375619fb00847), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/mutations@6.0.0
  - @ifc-lite/data@7.5.0
  - @ifc-lite/parser@11.8.0
  - @ifc-lite/export@11.0.0
  - @ifc-lite/create@10.0.0
  - @ifc-lite/sdk@13.2.0
  - @ifc-lite/bcf@6.2.2
  - @ifc-lite/flow-nodes@0.17.0
  - @ifc-lite/clash@4.0.3
  - @ifc-lite/wasm@19.1.0
  - @ifc-lite/geometry@12.1.0
  - @ifc-lite/extensions@0.14.2
  - @ifc-lite/sandbox@4.4.0
  - @ifc-lite/rules@0.9.0
  - @ifc-lite/flow@0.11.0
  - @ifc-lite/cache@3.9.4
  - @ifc-lite/ids@5.1.0
  - @ifc-lite/ids-authoring@0.4.6
  - @ifc-lite/ifcx@6.2.0
  - @ifc-lite/collab@0.13.0
  - @ifc-lite/query@3.1.0
  - @ifc-lite/merge@0.5.5
  - @ifc-lite/ai@0.2.8
  - @ifc-lite/diff@0.13.18

## 0.42.1

### Patch Changes

- Updated dependencies [[`c60805f`](https://github.com/LTplus-AG/ifc-lite/commit/c60805f608389bcb040bac2029cb7afd0cc7fd6e), [`c3cd210`](https://github.com/LTplus-AG/ifc-lite/commit/c3cd210a18dff47eeaac6f8780b0cbaa08e19000), [`0709363`](https://github.com/LTplus-AG/ifc-lite/commit/0709363622ed58c60469de554cf2586c5e3680eb), [`b83225c`](https://github.com/LTplus-AG/ifc-lite/commit/b83225c82750bd37ad829754ae5c6ccdeefecd6d), [`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`0d25913`](https://github.com/LTplus-AG/ifc-lite/commit/0d25913e29930a8403dae6febfbb195e8c14d41d), [`3323af9`](https://github.com/LTplus-AG/ifc-lite/commit/3323af9283564b8355b33d81c4c63366fc873886), [`848a551`](https://github.com/LTplus-AG/ifc-lite/commit/848a551853995e747e9df92df6fe4df7645acb65), [`b851dac`](https://github.com/LTplus-AG/ifc-lite/commit/b851dac810a39147b296e44e4494057799ebd0b1), [`1f31fe9`](https://github.com/LTplus-AG/ifc-lite/commit/1f31fe977fe2b3ed5e3cff4c19de0148e4de2dff), [`0dcf3fb`](https://github.com/LTplus-AG/ifc-lite/commit/0dcf3fb5310375f1f0309543cab599305fe72667), [`72406e2`](https://github.com/LTplus-AG/ifc-lite/commit/72406e20ced15ef280a66a0f99b562ca656c6237), [`c7e8937`](https://github.com/LTplus-AG/ifc-lite/commit/c7e8937f3d954f5d0f9db2a9b6603bf7fb7e9eb0), [`9d42934`](https://github.com/LTplus-AG/ifc-lite/commit/9d42934790783609e063fc4eb2f67469bcf31950), [`baf8747`](https://github.com/LTplus-AG/ifc-lite/commit/baf8747b57b9ddd3bdc294f2fae25e9933adc929), [`050c929`](https://github.com/LTplus-AG/ifc-lite/commit/050c929e7366487f6e65f4e73194ffe37eab2b8f), [`a8a673c`](https://github.com/LTplus-AG/ifc-lite/commit/a8a673cb53dd0650ff84532d005e98ad7e90729b)]:
  - @ifc-lite/create@9.0.0
  - @ifc-lite/data@7.4.2
  - @ifc-lite/wasm@19.0.1
  - @ifc-lite/sdk@13.1.0
  - @ifc-lite/geometry@12.0.1
  - @ifc-lite/mutations@5.4.0
  - @ifc-lite/parser@11.7.0
  - @ifc-lite/export@10.0.1
  - @ifc-lite/ids@5.0.3
  - @ifc-lite/ids-authoring@0.4.5
  - @ifc-lite/rules@0.8.20
  - @ifc-lite/diff@0.13.17

## 0.42.0

### Minor Changes

- [#14538](https://github.com/LTplus-AG/ifc-lite/pull/14538) [`c8fb335`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb335df1152d29124f4042efca85e7e3239a0c) Thanks [@louistrue](https://github.com/louistrue)! - Parametric definitions now evaluate with ifcx-param 0.5.0, and the `difference` and `union` of solids are computed with ifc-lite's exact boolean kernel in double precision. A boolean the kernel cannot compute is an evaluation error with the code `kernelBoolean`; one that needs more than its work budget reports `pending`. Circles have 32 points and no longer 16, so a round solid evaluated again has another mesh and `outputDigest`. The `param_*` tools of the MCP server and the definition editor of the viewer use the same version. The bundled `param-slice.ifcx` sample is rebaked.
  
  **For callers:** the `outputDigest` that an older version stored for a round solid does not match the one a new evaluation gives. A file whose inputs have not changed is not evaluated again when it is opened: it keeps its stored mesh, and its stored digest still matches that mesh.

- [#14539](https://github.com/LTplus-AG/ifc-lite/pull/14539) [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619) Thanks [@louistrue](https://github.com/louistrue)! - `bsdd_search`, `bsdd_class` and `bsdd_property_sets` use a model the token may read. The viewer that opens at start shows a model the server's scope permits.
  
  **For callers with `modelIds`:** when none of the loaded models is permitted, the three bSDD tools answer `MODEL_NOT_FOUND`, where they answered with any loaded model before. `MCPServer.maybeAutoOpenViewer` opens the first permitted model, and returns `null` when there is none. It took the first loaded model before.

- [#14589](https://github.com/LTplus-AG/ifc-lite/pull/14589) [`0198a4a`](https://github.com/LTplus-AG/ifc-lite/commit/0198a4adbcb9c0482ca66029aca1d02f84186adf) Thanks [@louistrue](https://github.com/louistrue)! - The `modelIds` of a token now also apply to the files of loaded models. This concerns programs that embed the server and set `modelIds`; the command line server never sets it.
  
  - Without `--allow` (`allowedPaths`), the folder of a loaded model is an allowed folder only for a token that may read the model. The working and temp folders stay allowed. To let a limited token use another folder, set `--allow <folder>` (`allowedPaths`). `--allow` replaces the default folders for every token, so name every folder that is still needed, including those of the models and the working and temp folders.
  - The file of a loaded model that the token may not read cannot be opened by any tool, also with `--allow`.
  
  Tokens without `modelIds` are not affected.

- [#14539](https://github.com/LTplus-AG/ifc-lite/pull/14539) [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619) Thanks [@louistrue](https://github.com/louistrue)! - `viewer_close`, `viewer_set_section`, `viewer_clear_section` and `viewer_color_by_storey` leave the viewer as it is when it shows a model the token may not read.
  
  **For callers with `modelIds`:** in that case the four tools change nothing and answer like `viewer_status`, with `{ open: true, modelId: null, selection: [] }`. They changed or closed the viewer before.

- [#14539](https://github.com/LTplus-AG/ifc-lite/pull/14539) [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619) Thanks [@louistrue](https://github.com/louistrue)! - When the viewer shows a model the token may not read, `viewer_status` and the status resource say only that a viewer is open, and the selection tools report no selection. No viewer tool gives the model, what is picked in it or the address of the viewer. `viewer_wait_for_selection` waits for a pick in a model the token may read, and subscribers get no notice of a pick in another one.
  
  **For callers with `modelIds`:** in that case `viewer_status` and the resource `ifc-lite://viewer/status` leave out `url`, `port`, `startedAt` and `clientCount`, and `viewer_open` fails with `UNSUPPORTED_OPERATION` and an error that names no model. It failed with `INTERNAL_ERROR` before.

- [#14485](https://github.com/LTplus-AG/ifc-lite/pull/14485) [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f) Thanks [@louistrue](https://github.com/louistrue)! - Merging models no longer misreads the angles, areas and volumes of a model whose units differ from the first model's. Only the length unit was compared, so a model in radians merged into one in degrees kept its numbers and its bends and arcs collapsed, without a warning. By default a model that holds values in another plane angle, area or volume unit now stays its own `IfcProject`, as one in another length unit already did, and the warning names the units that differ. A model without such values still merges into one project, since nothing in it can be misread; in doubt a unit counts as used. An already merged model now merges only if every one of its projects fits, and `normalize` rescales it only if its projects share their units. A unit whose definition leads back to itself is unreadable instead of blocking the merge. Rounded conversion factors, such as a degree written as `1.745E-2`, count as the same unit. `unitReconciliation: 'normalize'` does not convert angles, so it also keeps a model with values in another plane angle unit apart. The merged file then has more than one `IfcProject`, which strict validators reject, and is correct for software that applies each project's own units; ifc-lite's own geometry still reads the whole file in the first project's units. Other units, such as mass, flow, pressure or currency, still do not keep a model apart and their values are still not converted, but the merge now warns and names the units that differ. A repeated GlobalId no longer unifies onto a copy in such a separate project.
  
  Breaking: by default, a later model in the first model's length unit that holds values in another plane angle, area or volume unit is no longer merged into the first model's `IfcProject` but kept as its own, and `normalize` now keeps any model with values in another plane angle unit apart. `ifc-lite merge` in `@ifc-lite/cli` and `GeometryProcessor.exportMerged` in `@ifc-lite/geometry` therefore give different results by default as well. If all models share one length unit, `unitReconciliation: 'assume-shared'` (`--unit-reconciliation assume-shared` in the CLI, `unit_reconciliation` in the MCP tool `model_merge`) still merges them into one project as before, without a conversion or a unit warning. `exportMerged` in `@ifc-lite/wasm` and `@ifc-lite/geometry` has no option for that.

- [#14485](https://github.com/LTplus-AG/ifc-lite/pull/14485) [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f) Thanks [@louistrue](https://github.com/louistrue)! - Merging models puts fewer elements on the wrong floor or in the wrong building. A storey of a later model is matched to one of the first model only inside the building its own building was matched to, so two buildings that both have an "EG" keep their storeys apart. All storey names are matched before any elevation. Where a building repeats a name, equally close storeys pair up from the lowest, not in file order. By elevation, a storey goes to the nearest one, at most 0.5 m away in any length unit, instead of the first one within 0.5 model units or 1 % of its elevation, which was a floor too low at absolute heights. Where the storey names of the later model are shifted, such as "Level 0" to "Level 2" against "Level 1" to "Level 3", elevations decide if they match more storeys than the names do, whatever order the storeys and files are listed in. Names and elevations alone cannot always tell a shifted name from another height zero, so the merge now warns about storeys that joined one at another height and names them. A site, building or storey that repeats a GlobalId of the first model is matched to it, unless one model uses the GlobalId twice, or the GlobalId contradicts a storey's name and height and another storey fits both (with `by-name`, the name alone); such a container is now written on its own with a new GlobalId, unless its name or height matches it. Buildings that share a name are matched in file order; before, the first of them went to the last one of the first model. Storeys in IFC4X3 facilities stay in their own facility. The TypeScript merge reads elevations with the shared STEP number reader, so `1.E400` is no height instead of one that matches every storey. A storey whose building is kept apart, or with two equally near storeys, is now written on its own.
  
  Breaking: storeys of a later model can now join a different storey of the first model than before, or be written on their own. Unless a repeated GlobalId matches it, a storey only matches inside its own building and, by elevation, only the nearest storey at most 0.5 m away. `ifc-lite merge` in `@ifc-lite/cli` and `GeometryProcessor.exportMerged` in `@ifc-lite/geometry` therefore give different results by default as well. `mergeStoreys` (`--merge-storeys` in the CLI, `merge_storeys` in the MCP tool `model_merge`) still chooses between names and elevations, but every mode follows the new rules, and no option in any package restores the old matching.

### Patch Changes

- [#14539](https://github.com/LTplus-AG/ifc-lite/pull/14539) [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619) Thanks [@louistrue](https://github.com/louistrue)! - When a path is outside the allowed folders, the error no longer lists a folder that is allowed only because of a loaded model the token may not read.

- [#14539](https://github.com/LTplus-AG/ifc-lite/pull/14539) [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619) Thanks [@louistrue](https://github.com/louistrue)! - When a tool is called without `model_id` and cannot pick a model itself, the error names only models the token may read.

- [#14589](https://github.com/LTplus-AG/ifc-lite/pull/14589) [`0198a4a`](https://github.com/LTplus-AG/ifc-lite/commit/0198a4adbcb9c0482ca66029aca1d02f84186adf) Thanks [@louistrue](https://github.com/louistrue)! - When a link leads outside the allowed folders, the error names the path the caller gave, not the file or folder the link leads to.

- [#14539](https://github.com/LTplus-AG/ifc-lite/pull/14539) [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619) Thanks [@louistrue](https://github.com/louistrue)! - When a tool refuses to overwrite the file of a loaded model, the error names the path only as the caller gave it, and mentions the model only when the token may read it.

- [#14615](https://github.com/LTplus-AG/ifc-lite/pull/14615) [`90d0b37`](https://github.com/LTplus-AG/ifc-lite/commit/90d0b379b5dedb62433dbbf73eb48c8750bd1af6) Thanks [@louistrue](https://github.com/louistrue)! - Undoing an unrecorded delete of an added entity keeps the entity's history rows in their old places, so the next undo reverts the step before it. If the inverse does not restore the entity, as in `mutation_undo`, the undo now fails with an error and changes nothing. A recorded step that deletes and restores the same entity no longer moves its history rows.
- Updated dependencies [[`dc41e85`](https://github.com/LTplus-AG/ifc-lite/commit/dc41e85bae53e80737bd45190633a53acbc4aae8), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`9680385`](https://github.com/LTplus-AG/ifc-lite/commit/96803856f2cec6334b03d58940fbbcd227c5d40e), [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`30a5bb3`](https://github.com/LTplus-AG/ifc-lite/commit/30a5bb3effa8b11024363a1d7ffb86426b96a63b), [`fd9c8d7`](https://github.com/LTplus-AG/ifc-lite/commit/fd9c8d7238e0923365a5b460bd7def6b1abdbfe0), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`39fd8b6`](https://github.com/LTplus-AG/ifc-lite/commit/39fd8b6056d4401af986fd943695449981954130), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`937944f`](https://github.com/LTplus-AG/ifc-lite/commit/937944f4ee0945d28587a3f9c68a8735d69f5c1c), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`9fd9aba`](https://github.com/LTplus-AG/ifc-lite/commit/9fd9aba2a44db61622bea127b233b0ac9f693a28), [`ae6e19c`](https://github.com/LTplus-AG/ifc-lite/commit/ae6e19cb7bd16f81c5106d9b8acf4048db360529), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`c8fb335`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb335df1152d29124f4042efca85e7e3239a0c), [`b7fa513`](https://github.com/LTplus-AG/ifc-lite/commit/b7fa5135d63a83cf61e92de8297e7ee8b57143a2), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`270b781`](https://github.com/LTplus-AG/ifc-lite/commit/270b781d1b8eb750ef6c140fab0dd1139156297a), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`280a069`](https://github.com/LTplus-AG/ifc-lite/commit/280a069714eee73ddf516ed859f0a19619f82012), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`9034a2f`](https://github.com/LTplus-AG/ifc-lite/commit/9034a2f172ec5024d21ff11839d1eb26d0c29c4f), [`d960252`](https://github.com/LTplus-AG/ifc-lite/commit/d960252e35ed29f043750f6c4754c55f1e913ed9), [`6b538bc`](https://github.com/LTplus-AG/ifc-lite/commit/6b538bc7f6bf435e3d57e931301706924899ac23), [`63f8864`](https://github.com/LTplus-AG/ifc-lite/commit/63f88646c1b75ef19b83da4d3e2e40f310ca6ec8), [`6652023`](https://github.com/LTplus-AG/ifc-lite/commit/665202326fb2bc4f297aa6a487e58314238b0c3b), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`e1443da`](https://github.com/LTplus-AG/ifc-lite/commit/e1443da35ab5caa5e03da9ed51c546a4b7b0a8b9), [`7c52c65`](https://github.com/LTplus-AG/ifc-lite/commit/7c52c6577a5d7ff961ce2ebda51046a088340070), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`95d81c4`](https://github.com/LTplus-AG/ifc-lite/commit/95d81c4c9422668f5570bca58f2c75c5b90594fd), [`7890713`](https://github.com/LTplus-AG/ifc-lite/commit/789071373a038d2a1f1bf813aa56d1cfee113a68), [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933), [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5), [`7c7dbd9`](https://github.com/LTplus-AG/ifc-lite/commit/7c7dbd96d6f47367873faca5e094a2b65f88e02b), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4), [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820), [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933), [`d84c8c1`](https://github.com/LTplus-AG/ifc-lite/commit/d84c8c1a783bc2c9f6afc24cb4fc86043f37faa1), [`c51fccd`](https://github.com/LTplus-AG/ifc-lite/commit/c51fccdf2b60421e3733751f24f6f499434f2d29), [`90d0b37`](https://github.com/LTplus-AG/ifc-lite/commit/90d0b379b5dedb62433dbbf73eb48c8750bd1af6), [`cb59525`](https://github.com/LTplus-AG/ifc-lite/commit/cb59525d3102c4d2b34841f6d132f34db86f1287), [`b429d4e`](https://github.com/LTplus-AG/ifc-lite/commit/b429d4e4d635b32057d394de094b73080ddeabf8), [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631)]:
  - @ifc-lite/wasm@19.0.0
  - @ifc-lite/mutations@5.3.0
  - @ifc-lite/cache@3.9.3
  - @ifc-lite/flow@0.10.1
  - @ifc-lite/ids-authoring@0.4.4
  - @ifc-lite/rhino3dm@0.3.1
  - @ifc-lite/sdk@13.0.1
  - @ifc-lite/clash@4.0.2
  - @ifc-lite/collab@0.12.0
  - @ifc-lite/create@8.0.0
  - @ifc-lite/export@10.0.0
  - @ifc-lite/data@7.4.1
  - @ifc-lite/parser@11.6.0
  - @ifc-lite/ifcx@6.1.0
  - @ifc-lite/geometry@12.0.0
  - @ifc-lite/encoding@2.6.0
  - @ifc-lite/diff@0.13.16
  - @ifc-lite/viewer-core@0.3.5
  - @ifc-lite/rules@0.8.19
  - @ifc-lite/ai@0.2.7
  - @ifc-lite/flow-nodes@0.16.3
  - @ifc-lite/ids@5.0.2
  - @ifc-lite/query@3.0.1

## 0.41.0

### Minor Changes

- [#14254](https://github.com/LTplus-AG/ifc-lite/pull/14254) [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2) Thanks [@louistrue](https://github.com/louistrue)! - IFCX type nodes of every class the IFC schema gives a type class, MEP included, are read as types (`IfcValveType`, `IfcPipeFittingType`), related to their occurrences by `IfcRelDefinesByType` and kept out of the spatial tree. The stored input values of a parametric object show as one `IfcxParam_Values` property set on the type and on each occurrence, with the IFC measure type where the file embeds the pinned definition; other `ifcxparam::` keys no longer show as properties. The set is read-only: `MutablePropertyView` refuses to change it, and `draftApplyOps` now rejects `set_property`/`set_attribute` on `IfcxParam_Values`. An IFCX export writes it as an ordinary `User IfcxParam_Values` set. `PropertyTable` rows can carry an IFC measure type. The `IfcxParam_Values` set is new, so existing callers that never wrote that name are not broken.

- [#14250](https://github.com/LTplus-AG/ifc-lite/pull/14250) [`a29662d`](https://github.com/LTplus-AG/ifc-lite/commit/a29662d6fdf308953c566fb43f0fa52ffc054d61) Thanks [@louistrue](https://github.com/louistrue)! - The MCP server has nine read-only tools to write and check parametric object definitions: `param_examples`, `param_check`, `param_edit`, `param_flex`, `param_cases`, `param_preview`, `param_explain`, `param_print` and `param_pin`. They come from the `ifcx-param` npm package (0.4.0), which is a new dependency. The evaluator loads on the first call, in a worker thread, so long calls do not hold up other tools.

- [#14295](https://github.com/LTplus-AG/ifc-lite/pull/14295) [`9de4a90`](https://github.com/LTplus-AG/ifc-lite/commit/9de4a90a10689e047ea6552cac83bb68cbc0335c) Thanks [@louistrue](https://github.com/louistrue)! - Migrate Rhino import and export to the RhinoCommon-generated rhino3dm 9.3 beta bindings. Preserve text after emoji and rare CJK characters in Rhino 7 and 8 archives. The Rhino adapter, CLI and MCP server now require Node.js 22 or later.

- [#14410](https://github.com/LTplus-AG/ifc-lite/pull/14410) [`ddf580f`](https://github.com/LTplus-AG/ifc-lite/commit/ddf580f8b078e59756252315902bd0f9a4479b61) Thanks [@louistrue](https://github.com/louistrue)! - Keep materials, property and quantity sets, types and related metadata when extracting IFC subsets. Shared relationships list only retained objects. Extracts can contain identifying data on spatial ancestors, hosted elements and shared definitions. Review them before sharing.

- [#14356](https://github.com/LTplus-AG/ifc-lite/pull/14356) [`a73b8d0`](https://github.com/LTplus-AG/ifc-lite/commit/a73b8d0dce4640692d8ec2751c86dd0461d766ab) Thanks [@louistrue](https://github.com/louistrue)! - Preserve prior property values, value types, IFC datatypes, and unit references when undoing type-changing single-property updates in live MCP sessions.
  
  MCP `entity_set_property`, `mutation_batch`, and `script_run_mutate` now record single-property updates through `recordCompoundMutation` (with an explicit `{ recordPropertyUndo: true }` opt-in on `createHeadlessMutateAdapter` so CLI, flow, and non-undoable bulk writes keep zero compound retention overhead). Live-session undo losslessly restores the prior overlay entry — removing it on return to an untouched base property so STEP export reuses the original source atom (including IFC unit references) verbatim. Breaking in `@ifc-lite/mcp` (`0.x` minor): unrecorded or serialized-overlay raw `UPDATE_PROPERTY` replay now fails closed with `INVALID_INPUT` on incompatible non-null value/type pairs instead of silently corrupting exports (absent `null` prior values remain revertible across all property types, and `Logical` preserves `IFCLOGICAL(.U.)`).

### Patch Changes

- [#14299](https://github.com/LTplus-AG/ifc-lite/pull/14299) [`5337a03`](https://github.com/LTplus-AG/ifc-lite/commit/5337a031e5482b72424e042a1232401fca32f160) Thanks [@louistrue](https://github.com/louistrue)! - Align the IFC catalog and MCP consumer on A2UI web core 0.18.0 with agent
  0.4.0. The agent now validates nested renderer calls and rejects out-of-scope
  `@index` calls in v1.0 surfaces.

- [#14358](https://github.com/LTplus-AG/ifc-lite/pull/14358) [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125) Thanks [@louistrue](https://github.com/louistrue)! - Share embedded definition validation between IFCX properties and evaluation. Keep derived parameter values read-only while allowing ordinary property sets of the same name.
- Updated dependencies [[`af7b38c`](https://github.com/LTplus-AG/ifc-lite/commit/af7b38cde93fc52de17ffcaabfb4bb1152c85e2b), [`5bafd86`](https://github.com/LTplus-AG/ifc-lite/commit/5bafd861c669af1582ccc421a694cadb7678756c), [`f60c21e`](https://github.com/LTplus-AG/ifc-lite/commit/f60c21ef9b995940e30858d62977807ce9570121), [`bbef76c`](https://github.com/LTplus-AG/ifc-lite/commit/bbef76cb07ec6bab6c6938be9ffadd22a4d25443), [`7bc37f0`](https://github.com/LTplus-AG/ifc-lite/commit/7bc37f0f5cdc23d5cf7f9468544be2bfae305e9b), [`4b0e220`](https://github.com/LTplus-AG/ifc-lite/commit/4b0e2204bb47299d49e4cdff5e4c158ed28bba7f), [`c11c5d7`](https://github.com/LTplus-AG/ifc-lite/commit/c11c5d79ba7e87f6d34b0dd356436f05af36fe14), [`52c495b`](https://github.com/LTplus-AG/ifc-lite/commit/52c495bdfd8b515f263b80722187e631b9780ed2), [`023a7f5`](https://github.com/LTplus-AG/ifc-lite/commit/023a7f58a9c482c0b5dcce8353b587c18b1b6eb3), [`96771b4`](https://github.com/LTplus-AG/ifc-lite/commit/96771b487088fbb666ba8978aa930e50097edbc4), [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`af2d064`](https://github.com/LTplus-AG/ifc-lite/commit/af2d0645c6d243f554e562301215f1012ca8d3b9), [`885759c`](https://github.com/LTplus-AG/ifc-lite/commit/885759ca55bacaed43c7835fbf771cd4420ff879), [`efd0705`](https://github.com/LTplus-AG/ifc-lite/commit/efd070554ff433743ae285cf58da1b148824a4bb), [`5301ed5`](https://github.com/LTplus-AG/ifc-lite/commit/5301ed559bb6eaf90fc1fa41178f62cddc1701ee), [`e6beae0`](https://github.com/LTplus-AG/ifc-lite/commit/e6beae0d423ab3136bb78e40fd59718dabb44134), [`5337a03`](https://github.com/LTplus-AG/ifc-lite/commit/5337a031e5482b72424e042a1232401fca32f160), [`9c065bf`](https://github.com/LTplus-AG/ifc-lite/commit/9c065bf93143cd36728b6f676c804e51de7cc126), [`062185f`](https://github.com/LTplus-AG/ifc-lite/commit/062185faacfab981e22084506e4ed0a79799c47c), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`4ddc911`](https://github.com/LTplus-AG/ifc-lite/commit/4ddc9118ffdebbce924002dd89466b3c20e1836a), [`b1a6c05`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6c05c1c7a48311bf8fd9a3c75d9a283e9c669), [`38a75ea`](https://github.com/LTplus-AG/ifc-lite/commit/38a75ea47106df8a532815b4e49ed6bd15831f6d), [`f09906a`](https://github.com/LTplus-AG/ifc-lite/commit/f09906a093a610b154fdef157c17bb5ad8a42b59), [`2fc6943`](https://github.com/LTplus-AG/ifc-lite/commit/2fc6943f005f4324db51236bf2b663df10a76930), [`fd8eb9b`](https://github.com/LTplus-AG/ifc-lite/commit/fd8eb9b2a2816e0b436e02f64f54c3641c54f9b4), [`0929b98`](https://github.com/LTplus-AG/ifc-lite/commit/0929b981e46b212780cb4856a7a3ecd6ca26c0ea), [`0b69a20`](https://github.com/LTplus-AG/ifc-lite/commit/0b69a2023495981499b874a19c8129bfaf782108), [`8118776`](https://github.com/LTplus-AG/ifc-lite/commit/81187764515bca89ab16a60282dc583a6fe0754b), [`fc285f1`](https://github.com/LTplus-AG/ifc-lite/commit/fc285f1268b6c574b339b4240279d0ceb75ddb2f), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`b4492f3`](https://github.com/LTplus-AG/ifc-lite/commit/b4492f381a94978b819f58e82362807f8fb9788a), [`40fe077`](https://github.com/LTplus-AG/ifc-lite/commit/40fe077b958239d4119ec42db3749da0cc8ec467), [`afb9c14`](https://github.com/LTplus-AG/ifc-lite/commit/afb9c146532c42aa0b8be830def74f3623642773), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab), [`53af6b4`](https://github.com/LTplus-AG/ifc-lite/commit/53af6b4f834af08ed6fb925fea7b6d879df75031), [`23cd2b6`](https://github.com/LTplus-AG/ifc-lite/commit/23cd2b6cab06c305f235d36c223f4105a2cbf6d2), [`4c623fc`](https://github.com/LTplus-AG/ifc-lite/commit/4c623fc7db825b71f27dec7901be6a2652710323), [`853884d`](https://github.com/LTplus-AG/ifc-lite/commit/853884d4e86e4a4de78400ae62838b1c18e8d8b1), [`3658eee`](https://github.com/LTplus-AG/ifc-lite/commit/3658eee4b8b5ed4ba0e1630d2304686f30cf7e5c), [`824abc3`](https://github.com/LTplus-AG/ifc-lite/commit/824abc37b7bbaaf46705ba4cb28b5efb010c55d8), [`1caeaff`](https://github.com/LTplus-AG/ifc-lite/commit/1caeaffa000ac308709bb4b4ced55d2721c53771), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`ccb7fdb`](https://github.com/LTplus-AG/ifc-lite/commit/ccb7fdb514d0de9e0110e45325feba1841fe4faf), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`64dde22`](https://github.com/LTplus-AG/ifc-lite/commit/64dde22e39b72c737a7d20242e3c8e1ab2cb77c8), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`1dbc12f`](https://github.com/LTplus-AG/ifc-lite/commit/1dbc12fa70d2533aed33e58d8691b8145e5c1238), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`a4e2a63`](https://github.com/LTplus-AG/ifc-lite/commit/a4e2a63887e7bb2e41d3a5b5439f291dd2120d9e), [`14bebcb`](https://github.com/LTplus-AG/ifc-lite/commit/14bebcbd7d010a206b3ceb89b645db2e1b29fc78), [`6b77815`](https://github.com/LTplus-AG/ifc-lite/commit/6b77815e57c0a7c44bd852276324c7b080f7d428), [`9ffd4db`](https://github.com/LTplus-AG/ifc-lite/commit/9ffd4dbc69df6560832a7cb30816605afd557330), [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a), [`7500cd3`](https://github.com/LTplus-AG/ifc-lite/commit/7500cd3d18beecbb981d19183b21ca87fe78a6ba), [`1150105`](https://github.com/LTplus-AG/ifc-lite/commit/11501055d26501c9e135aeffa04f8d6c2bd9837b), [`7061662`](https://github.com/LTplus-AG/ifc-lite/commit/70616625f8e6fe2a3a824f8b0ba1e9eb7d469c3c), [`c6d1200`](https://github.com/LTplus-AG/ifc-lite/commit/c6d12004286af228f8b85fabd097852af4ea5317), [`57504c7`](https://github.com/LTplus-AG/ifc-lite/commit/57504c7aeb78650c2727de1da1b9af4d1fedba19), [`c64e524`](https://github.com/LTplus-AG/ifc-lite/commit/c64e5243e39d3afc85873f0af69d89ef59ca8d66), [`05d3576`](https://github.com/LTplus-AG/ifc-lite/commit/05d357677065e403dc92c579b102082e7222d5a0), [`9de4a90`](https://github.com/LTplus-AG/ifc-lite/commit/9de4a90a10689e047ea6552cac83bb68cbc0335c), [`e4d7904`](https://github.com/LTplus-AG/ifc-lite/commit/e4d790488a9511dcc218608f64c2a40963a8a1f9), [`1673e5a`](https://github.com/LTplus-AG/ifc-lite/commit/1673e5a3641ce800f9da1824467c6b95a117d9ff), [`c951ba5`](https://github.com/LTplus-AG/ifc-lite/commit/c951ba5ebb3e2cb3727feb788e6a268f11e2dc09), [`fb5e526`](https://github.com/LTplus-AG/ifc-lite/commit/fb5e52602dd869230e4eafa87bd3841b08eccfe7), [`a60d349`](https://github.com/LTplus-AG/ifc-lite/commit/a60d349896118887c3c18b6f23774c2ca4a9b46e), [`0dc8362`](https://github.com/LTplus-AG/ifc-lite/commit/0dc8362623ad0fa850f79c8421a9f31b283d4125), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`4dbcf08`](https://github.com/LTplus-AG/ifc-lite/commit/4dbcf08ec078d028fb864b8af5cfb6df996de46d), [`ba57690`](https://github.com/LTplus-AG/ifc-lite/commit/ba57690444941fa691dae91342b10597191bb9ee), [`a20e344`](https://github.com/LTplus-AG/ifc-lite/commit/a20e344fc968cd8b175ed60d891c81f850f1f379), [`8a6f8dc`](https://github.com/LTplus-AG/ifc-lite/commit/8a6f8dc01860315e59a19a66b06cc000c5da2f0f), [`5c5ff9a`](https://github.com/LTplus-AG/ifc-lite/commit/5c5ff9ab166af4ef950bbf8598440c4a76fd7e08), [`a616b5f`](https://github.com/LTplus-AG/ifc-lite/commit/a616b5fccfa944565b5c9b628cb46391ace8d6ad), [`0a35847`](https://github.com/LTplus-AG/ifc-lite/commit/0a35847b386ac645712a2082f15683b23a11b317), [`dd9b2e0`](https://github.com/LTplus-AG/ifc-lite/commit/dd9b2e0e075e2b6c203477d274c4adaa1cd18d29), [`6988fce`](https://github.com/LTplus-AG/ifc-lite/commit/6988fcecd12a1ac4f47701692c7df04a9bd1a2ce), [`ddf580f`](https://github.com/LTplus-AG/ifc-lite/commit/ddf580f8b078e59756252315902bd0f9a4479b61), [`d125b19`](https://github.com/LTplus-AG/ifc-lite/commit/d125b1962eded60b0eb22f99de809d6a57c61ee0), [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373), [`a73b8d0`](https://github.com/LTplus-AG/ifc-lite/commit/a73b8d0dce4640692d8ec2751c86dd0461d766ab), [`0fc28aa`](https://github.com/LTplus-AG/ifc-lite/commit/0fc28aaa561e008341d0855542174659f38c83e7), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`099359d`](https://github.com/LTplus-AG/ifc-lite/commit/099359d4f316d93b56b61a7a5b45de5a141d4dd7), [`696c409`](https://github.com/LTplus-AG/ifc-lite/commit/696c409348e254603d92625bf90889c78e35383b), [`3550b53`](https://github.com/LTplus-AG/ifc-lite/commit/3550b5322daba3bf69ca67b1fd93aadf35116306), [`5f5ecf4`](https://github.com/LTplus-AG/ifc-lite/commit/5f5ecf49e821c6f03dcd99c5673eb49978b32d2c), [`f48af71`](https://github.com/LTplus-AG/ifc-lite/commit/f48af71d9eb80019c59c0724640e219dbef67af4)]:
  - @ifc-lite/a2ui@0.4.0
  - @ifc-lite/geometry@11.3.0
  - @ifc-lite/wasm@18.0.0
  - @ifc-lite/query@3.0.0
  - @ifc-lite/export@9.0.0
  - @ifc-lite/parser@11.5.2
  - @ifc-lite/diff@0.13.15
  - @ifc-lite/sdk@13.0.0
  - @ifc-lite/ids-authoring@0.4.3
  - @ifc-lite/data@7.4.0
  - @ifc-lite/ifcx@6.0.0
  - @ifc-lite/mutations@5.2.0
  - @ifc-lite/cache@3.9.2
  - @ifc-lite/collab@0.11.3
  - @ifc-lite/create@7.0.0
  - @ifc-lite/rhino3dm@0.3.0
  - @ifc-lite/sandbox@4.3.0
  - @ifc-lite/clash@4.0.1
  - @ifc-lite/viewer-core@0.3.4
  - @ifc-lite/flow-nodes@0.16.2
  - @ifc-lite/ai@0.2.6
  - @ifc-lite/ids@5.0.1
  - @ifc-lite/rules@0.8.18
  - @ifc-lite/merge@0.5.4

## 0.40.1

### Patch Changes

- [#14019](https://github.com/LTplus-AG/ifc-lite/pull/14019) [`01859c9`](https://github.com/LTplus-AG/ifc-lite/commit/01859c993d05d98973e7e6569d935eadcbe915b2) Thanks [@louistrue](https://github.com/louistrue)! - Narrow extension inputs through the existing validators, use the Yjs and proj4 declarations directly, and document how storage and socket cleanup handle failures.
- Updated dependencies [[`de3ba1d`](https://github.com/LTplus-AG/ifc-lite/commit/de3ba1ded61d75c7287d5ecc5fd12a3836ae60af), [`2b83102`](https://github.com/LTplus-AG/ifc-lite/commit/2b83102f4c0e3f4b962526581d5b7c33b083c8ff), [`f5a8117`](https://github.com/LTplus-AG/ifc-lite/commit/f5a8117160f591ac054bbfb74fd0ef85a31b92bc), [`2d56233`](https://github.com/LTplus-AG/ifc-lite/commit/2d5623321da7b4437befe49852b1bf760f8244e8), [`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1), [`93970b8`](https://github.com/LTplus-AG/ifc-lite/commit/93970b8b55702b387bee30f41d8b62ab68a8f580), [`ecc7967`](https://github.com/LTplus-AG/ifc-lite/commit/ecc7967c39e8bc8336c742e607111994ac4cec40), [`01859c9`](https://github.com/LTplus-AG/ifc-lite/commit/01859c993d05d98973e7e6569d935eadcbe915b2)]:
  - @ifc-lite/extensions@0.14.1
  - @ifc-lite/flow-nodes@0.16.1
  - @ifc-lite/ids@5.0.0
  - @ifc-lite/export@8.0.2
  - @ifc-lite/create@6.4.2
  - @ifc-lite/data@7.3.1
  - @ifc-lite/geometry@11.2.0
  - @ifc-lite/ids-authoring@0.4.2
  - @ifc-lite/rules@0.8.17
  - @ifc-lite/sdk@12.0.1

## 0.40.0

### Minor Changes

- [#13746](https://github.com/LTplus-AG/ifc-lite/pull/13746) [`97c87fc`](https://github.com/LTplus-AG/ifc-lite/commit/97c87fc68a4a52ec3bace2b3741e07b0bf1660a7) Thanks [@louistrue](https://github.com/louistrue)! - `bcf_publication_check` no longer reads a `token_env` secret on the caller's say-so. The caller's `secret.read:NAME` in `capabilities` is now only a request; the server reads the variable only if it was started with `--bcf-grant secret.read:NAME` (or `ServerConfig.bcfPublicationGrants`).
  
  Migration: a `token_env` check returns PERMISSION_DENIED until the operator adds `--bcf-grant secret.read:NAME` for each token variable the tool may read.

### Patch Changes

- [#13733](https://github.com/LTplus-AG/ifc-lite/pull/13733) [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.

- [#13781](https://github.com/LTplus-AG/ifc-lite/pull/13781) [`4e76f07`](https://github.com/LTplus-AG/ifc-lite/commit/4e76f0766ea3c6c2a23dd62d2f534327dd0fb6fd) Thanks [@louistrue](https://github.com/louistrue)! - `describe_flow` now reports the authorization verdict `run_flow` applies. A graph with a malformed capability, or an external request the host did not grant, now comes back as `ok: false` with `grantError` saying why; before, `describe_flow` returned `ok: true` for both while `run_flow` refused them. The text summary keeps the wiring and availability counts when `grantError` is set.
  
  `run_flow`'s grant refusals no longer put the authorization digest in the error message. It is still in `details.authorization_digest`.

- [#13767](https://github.com/LTplus-AG/ifc-lite/pull/13767) [`1226330`](https://github.com/LTplus-AG/ifc-lite/commit/12263308bde4c6a106a45c2970c779f7f17cccdc) Thanks [@louistrue](https://github.com/louistrue)! - `--allow /` (or a drive root such as `C:\`) now admits the paths below it. The root check appended a second separator, so nothing under a filesystem root matched.

- [#13775](https://github.com/LTplus-AG/ifc-lite/pull/13775) [`aee26e4`](https://github.com/LTplus-AG/ifc-lite/commit/aee26e4aba3614591f7a9ec29997620c8338a4a6) Thanks [@louistrue](https://github.com/louistrue)! - The MCP safe-write helper is more robust:
  
  - A cancelled write stops sending data, and the helper leaves no partial file.
  - Operations that send no file data stop after 60 s instead of hanging.
  - It explains why when it cannot start, for example when the Node binary was removed.
  - It streams large outputs instead of holding them in memory.
  - It removes temporary files a killed helper left behind.
  
  Flow checkpoint stores keep the allowed root that approved them after the model that granted it unloads.
- Updated dependencies [[`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641), [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d), [`0804524`](https://github.com/LTplus-AG/ifc-lite/commit/0804524a72ff76be829c9be1c32aeb86b8f4b369), [`7287b5f`](https://github.com/LTplus-AG/ifc-lite/commit/7287b5ff6b1aa2e70e63e62f6d2e0e5bb178a998), [`2771e2f`](https://github.com/LTplus-AG/ifc-lite/commit/2771e2f6eb9a186fc637ef5e415a693cea3bfb20), [`d88d301`](https://github.com/LTplus-AG/ifc-lite/commit/d88d3018e8290a3287d09df2d214dd7cac3471e3), [`8c2f4c0`](https://github.com/LTplus-AG/ifc-lite/commit/8c2f4c046f38de478e5c902d2f0e2189e4767e40), [`68fef86`](https://github.com/LTplus-AG/ifc-lite/commit/68fef86f208f46b5391bbff38e84986e78e23d14), [`fcdc329`](https://github.com/LTplus-AG/ifc-lite/commit/fcdc329b220cce3d6478f4fea64ba51be1094e30), [`4b8be1f`](https://github.com/LTplus-AG/ifc-lite/commit/4b8be1f7df24d0f0f596f5597b1e9379ae48f4b1)]:
  - @ifc-lite/create@6.4.1
  - @ifc-lite/export@8.0.1
  - @ifc-lite/geometry@11.1.0
  - @ifc-lite/ids@4.1.1
  - @ifc-lite/parser@11.5.1
  - @ifc-lite/data@7.3.0
  - @ifc-lite/mutations@5.1.0
  - @ifc-lite/flow-nodes@0.16.0
  - @ifc-lite/wasm@17.1.0
  - @ifc-lite/ids-authoring@0.4.1
  - @ifc-lite/rules@0.8.16
  - @ifc-lite/diff@0.13.14

## 0.39.0

### Minor Changes

- [#12992](https://github.com/LTplus-AG/ifc-lite/pull/12992) [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa) Thanks [@louistrue](https://github.com/louistrue)! - Split non-cold-load WASM subsystems (exporters, LandXML, clash, scan, PDF vector, appearance, and on-demand 2D/topology/room tools) into a lazy secondary bundle (`@ifc-lite/wasm/extras` / `pkg-extras/ifc-lite-extras_bg.wasm`), remove `serde`/`serde-wasm-bindgen` from the core WASM bundle via exhaustive direct `js_sys::Object` diagnostics serializers, and stitch a transparent lazy bridge into `pkg/ifc-lite.{js,d.ts}` so cold IFC loads never fetch or compile `pkg-extras`.
  
  **Breaking change (browsers):** Browser callers invoking extras-backed exports (`export*`, `exportRustArtifact`, `diagnoseGeometry`, `doorTopology`, `ClashSession`, `SpacePlateHandle`, `meshOutline2d`, `splitMeshByZones`, `Contours2D`, LandXML/scan/PDF/appearance helpers) must call `await initExtras()` (or `await processor.ensureExtras()` / `await ensureWasmExtras()` from `@ifc-lite/geometry`) before first use. Calling them before `initExtras()` now throws an actionable error. Node.js 20.19+/22.12+ can initialize extras synchronously on first call when `require(esm)` is enabled and the package files are installed on disk. The `@ifc-lite/cli` / `@ifc-lite/mcp` / `@ifc-lite/sdk` / async `@ifc-lite/export` helpers / `GeometryProcessor.ensureExtras()` work on Node `>=20.0.0`.
  
  The default initializer's `InitOutput` now contains only the core WASM exports. Callers that consume raw extras exports must initialize `@ifc-lite/wasm/extras` directly and use its returned `InitOutput`.
  
  **Breaking change for `@ifc-lite/clash`**
  
  In browsers, `initClashWasm(coreBytes)` now loads the extras WASM from its default asset URL. If your app does not serve the extras asset there, call `await initClashWasm(coreBytes, extrasBytes)` to supply both binaries directly.
  
  **Breaking changes for SDK, CLI, and MCP**
  
  Keep the matching `pkg-extras` files alongside the core runtime when packaging or deploying these tools. The SDK's `analyzeDoorTopology`, `findDoorTopologyRoute`, `analyzeSpatialTopology`, and `findSpatialTopologyRoute` now reject if extras cannot load. CLI exports backed by Rust and MCP export and native room tools also require extras and report a failure if the runtime is unavailable.

- [#13648](https://github.com/LTplus-AG/ifc-lite/pull/13648) [`081c4a6`](https://github.com/LTplus-AG/ifc-lite/commit/081c4a6583c47ca2184d4c863bedb2128f3cff2d) Thanks [@louistrue](https://github.com/louistrue)! - Require independent invocation or digest-bound host grants before Flow documents can read environment secrets or use requested network destinations. Flow content digests now keep a JSON `__proto__` key as data instead of dropping it.
  
  Migration: a graph that declares `secret.read` or `network.fetch` no longer runs on its own declaration. `ifc-lite flow run`/`resume` exit 1 and `flow validate` exits 2 until each request is passed as `--grant secret.read:NAME` / `--grant network.fetch:HOST`. MCP `run_flow` and its checkpoint resume return PERMISSION_DENIED, and `describe_flow` reports the affected nodes unavailable, until the server starts with `--flow-grant DIGEST=CAPABILITY`; compute DIGEST from the reviewed graph with `ifc-lite flow digest <graph> [--input k=v]...` (`@ifc-lite/cli`). A graph or input containing a JSON `__proto__` key gets a new digest, so a checkpoint saved for one before the upgrade will not resume. Grants are exact: a wildcard or hostless `network.fetch` request can no longer be granted, so such graphs must name their hosts. In `@ifc-lite/flow-nodes`, `validateSecretReferences` and `resolveSecretValues` take a required host-grants argument and `usableSecretNames` a required second one.

- [#13605](https://github.com/LTplus-AG/ifc-lite/pull/13605) [`cbcb578`](https://github.com/LTplus-AG/ifc-lite/commit/cbcb578af0f5e6f317b32043e20ab4acf85278e1) Thanks [@louistrue](https://github.com/louistrue)! - Bind MCP file outputs and flow checkpoints to retained allowed-root directories so parent swaps, leaf symlinks, and hard-link aliases cannot redirect writes outside the configured roots.
  
  `FileCheckpointStore` now refuses a checkpoint whose path is itself a symbolic link (`ELOOP`), including from `ifc-lite flow-review`; this covers a dangling link at a new checkpoint path too. Point it at the real file instead. A checkpoint write whose new revision is on disk is no longer reported as failed when removing its emptied lock fails afterwards. MCP refuses a checkpoint path that is a FIFO or other non-regular file instead of blocking on it. Replacing an existing MCP output now needs a writable parent directory, because the file is swapped in by rename; in a sticky directory such as `/tmp`, another user's file can no longer be replaced. The replaced file keeps its mode but takes the writer's owner and group, and drops ACLs, extended attributes and other hard links. `bcf_export` and `model_save` now create missing parent folders inside the allowed roots, as the other export tools already did, and an existing FIFO, socket or device is refused as a destination. A read-only destination stays refused, and that now includes a read-only sidecar: a GUID map passed to `model_anonymize` or `model_lod` metadata.

### Patch Changes

- [#13266](https://github.com/LTplus-AG/ifc-lite/pull/13266) [`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b) Thanks [@louistrue](https://github.com/louistrue)! - Release the redundant compressed LAZ buffer after opening and report decoder cleanup failures. Preserve error details in collaboration and extension recovery, reject malformed MCP bridge frames, and clarify the types and cleanup paths used by queries and server polling.

- [#13625](https://github.com/LTplus-AG/ifc-lite/pull/13625) [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.

- [#13744](https://github.com/LTplus-AG/ifc-lite/pull/13744) [`5097a9c`](https://github.com/LTplus-AG/ifc-lite/commit/5097a9cc671e3f31404ab0899f166dd0224b2c04) Thanks [@louistrue](https://github.com/louistrue)! - `describe_flow` no longer fails with INTERNAL_ERROR when the host's Flow grant for the graph is malformed or not exact. It returns `ok: false` with a `grantError` message instead.

- [#12585](https://github.com/LTplus-AG/ifc-lite/pull/12585) [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Keep an edited `IfcPropertyEnumeratedValue` an enumerated value on export, with its `EnumerationReference`, when its source enumeration holds string members and the new value is one of the enumeration's values (or joins several unambiguously), in both the TypeScript exporter and the Rust mutation-log writer. A non-string enumeration or a value outside the enumeration is still written as a single value. Only the enumeration as the source wrote it is trusted: when the same session edited that enumeration's `EnumerationValues` (or retyped or deleted it), the value is written as a single value. A member the session retyped or deleted itself is likewise written as a single value, and a value longer than 4096 characters is written as a single value rather than split. An enumeration of `IfcDescriptiveMeasure`, `IfcDate`, `IfcDateTime`, `IfcTime` or `IfcDuration` members is carried like one of labels. A string two members spell with different wrappers (`IfcLabel('ON')` and `IfcText('ON')`) is written as a single value, and a value naming any other member of that enumeration still keeps it. `MutablePropertyView.createPropertySet`, `setProperty`, and `applyMutationsBatch` now preserve optional `dataType` declarations on `CREATE_PROPERTY`, `UPDATE_PROPERTY`, and `CREATE_PROPERTY_SET` mutations so both writers agree on explicit `dataType` overrides. A property member the session renamed (its `Name`, by name or by position) is exported under its new name: an edit under its old name is a separate property and no longer replaces it, and an edit under its new name keeps its enumeration. When a renamed member and an edited property share a name, each keeps its own source unit. A regenerated set lists its rows by member, each read as the export writes it: a member the session deleted leaves it, one it named or renamed keeps its row under its new name, one it attached through `HasProperties` (an existing or a created property) stays in it, and an edited member keeps its edited class, value type and unit. A member left with no Name is no property and leaves the set. A renamed member with another edit the writer cannot spell keeps its new name in the set, so the export fails where it writes that member instead of silently leaving it out. The Rust writer now refuses an unwritable edit of a regenerated set's membership, as the TypeScript exporter does. `@ifc-lite/parser` now exports `extractPsetMemberRows`, which reads the rows of property records the caller already holds, and `ComplexPropertyBudget` so callers rebuilding property-set rows across multiple edited hosts can share one model-scoped budget. An `UPDATE_PROPERTY` mutation now records `oldDataType`, so undoing an edit restores the explicit `dataType` it replaced, in the viewer and in MCP `mutation_undo`. `MutablePropertyView.getBasePropertiesForEntity` is now public.

- [#12712](https://github.com/LTplus-AG/ifc-lite/pull/12712) [`c159e98`](https://github.com/LTplus-AG/ifc-lite/commit/c159e989eaea900f98b67dc88604f8f41b673c86) Thanks [@louistrue](https://github.com/louistrue)! - `analyzeConversionLoss(..., { sourcePrePasses: false })` now also skips the tessellation, structural-carrier and document-link pre-passes for merged, partial or edited exports, so face sets preview as blocked and carrier/document-link values preview as lost, matching what the export does. MCP `model_merge` passes it, so a merge into IFC2X3 with an IfcTriangulatedFaceSet is refused by its pre-check with the type named, instead of failing inside the export. `ifc-lite merge` now runs the same pre-check for each model in another schema and refuses before writing anything. Its `--schema` is read case-insensitively, as `convert` reads it, and a missing or unsupported value other than IFC2X3, IFC4, IFC4X3 or IFC5 is refused.

- [#13528](https://github.com/LTplus-AG/ifc-lite/pull/13528) [`5345761`](https://github.com/LTplus-AG/ifc-lite/commit/5345761377aba4c4bc018980f30603fb2ff4bc59) Thanks [@louistrue](https://github.com/louistrue)! - Extract read-only layer diff and merge preview tools from `layer-review.ts` into `layer-review-diff.ts` under 400 lines without changing exported APIs or runtime behavior.

- [#13573](https://github.com/LTplus-AG/ifc-lite/pull/13573) [`7df6ffe`](https://github.com/LTplus-AG/ifc-lite/commit/7df6ffef0a90920c47b5cd45fd05c459837c7255) Thanks [@louistrue](https://github.com/louistrue)! - Extract tool execution dispatch from `server.ts` into `tool-dispatch.ts` and read inspection tools from `tools/query.ts` into `tools/query-inspect.ts` under 400 lines, and eliminate remaining type-cast escape hatches.

- [#13488](https://github.com/LTplus-AG/ifc-lite/pull/13488) [`ceefc5d`](https://github.com/LTplus-AG/ifc-lite/commit/ceefc5db1209db846562f065c308faa57531e8da) Thanks [@louistrue](https://github.com/louistrue)! - Decompose MCP viewer tools into selection, appearance, and core viewer command modules with no behavior change.

- [#13664](https://github.com/LTplus-AG/ifc-lite/pull/13664) [`b68bc05`](https://github.com/LTplus-AG/ifc-lite/commit/b68bc05164d897732fd1258ecf30764aa6a3a474) Thanks [@louistrue](https://github.com/louistrue)! - Reject browser Origins outside the HTTP transport allowlist before authentication, request-body parsing, or session allocation.
  
  Allowlist entries are normalized to the form browsers send (lowercase host, default port dropped), and an entry that is not a bare http(s) origin stops the transport at startup.

- [#12514](https://github.com/LTplus-AG/ifc-lite/pull/12514) [`d436691`](https://github.com/LTplus-AG/ifc-lite/commit/d436691397c5dd86fcd8bf0d820da07ab6fdfea1) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `ifc-lite stats` and `model_stats` now convert every area and volume they sum to m2 and m3: by the quantity's own `Unit` when it declares one, else by its owning project's area, volume or length unit (including pending containment edits in live sessions). When a total converts non-SI quantities, `quantities.sourceUnits` (and `materials[].sourceUnits`) record the contributing source units, and the CLI and MCP text summaries state them; a project in square feet prints `9.29 m2 (converted from square foot)` instead of `100 m2`. Distinct quantity members read by the totals whose own `Unit` cannot be read have no known scale: they are left out of the totals and counted in `validation.unresolvedQuantityUnits` (shown in the text output too), rather than summed as written. Models already in SI are unchanged. `QuantityData` gains optional `explicitUnit`, `explicitUnitSiScale`, and `explicitUnitUnresolved`, so a quantity's own unit reaches `bim.quantities()`.
- Updated dependencies [[`ab4b240`](https://github.com/LTplus-AG/ifc-lite/commit/ab4b24066b1ae4e6f40922ed999a33538c7d5a62), [`ac6cded`](https://github.com/LTplus-AG/ifc-lite/commit/ac6cdedb24f4adfe88f5f7afaac56a6ee3eaed43), [`e35c982`](https://github.com/LTplus-AG/ifc-lite/commit/e35c982b7e6ccee56a78beec848b3cc0a6a26ab5), [`96c7527`](https://github.com/LTplus-AG/ifc-lite/commit/96c7527f7363b4653df8a796ffaf30ef15d5b2a5), [`5a2a460`](https://github.com/LTplus-AG/ifc-lite/commit/5a2a460b48e0880d212c94e27343fe38ebab4230), [`68de1db`](https://github.com/LTplus-AG/ifc-lite/commit/68de1db6a3ea4dd40cf5e9b06d2a9275eb52749c), [`c3a7141`](https://github.com/LTplus-AG/ifc-lite/commit/c3a7141436100f8f65964314bee2727ac4c6c5ad), [`22f29a5`](https://github.com/LTplus-AG/ifc-lite/commit/22f29a5990c5902ce99e149e397603dd41bb0d12), [`1634098`](https://github.com/LTplus-AG/ifc-lite/commit/1634098595b550d37751a0a7f3c4395edc444f28), [`3443736`](https://github.com/LTplus-AG/ifc-lite/commit/3443736ac53f3d8210c0368a3396d1202f06f035), [`ecd4a96`](https://github.com/LTplus-AG/ifc-lite/commit/ecd4a9687951f51dba045c17c1ffdbc22ac24fd8), [`1c4eaec`](https://github.com/LTplus-AG/ifc-lite/commit/1c4eaec0e17921a4724d62c45f1decebb8a1d333), [`06dc16f`](https://github.com/LTplus-AG/ifc-lite/commit/06dc16f692b38a03af172122ab2625eb93af766c), [`e06b142`](https://github.com/LTplus-AG/ifc-lite/commit/e06b14237a30e6700456e06b3f2c89a5e1a853ed), [`b16f61e`](https://github.com/LTplus-AG/ifc-lite/commit/b16f61e6e89433f2b7f69945efb275acbff0cdaa), [`eb1485a`](https://github.com/LTplus-AG/ifc-lite/commit/eb1485a01f3a50116f3a3710d5d80dbe344bc89f), [`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`c217db8`](https://github.com/LTplus-AG/ifc-lite/commit/c217db88fc8b04ec8626b96fe2e7e462d371d434), [`3414034`](https://github.com/LTplus-AG/ifc-lite/commit/34140348e828c38d8953771956d56e002cf933c0), [`50aaa75`](https://github.com/LTplus-AG/ifc-lite/commit/50aaa7596f32a494d99265a533259a9e92588c2b), [`f97ea34`](https://github.com/LTplus-AG/ifc-lite/commit/f97ea3441870a86392d1376063eb88001b5fb7a3), [`3ed793f`](https://github.com/LTplus-AG/ifc-lite/commit/3ed793fe0dd76aa8c4177ce28f63a0e239aebe08), [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04), [`9fda95c`](https://github.com/LTplus-AG/ifc-lite/commit/9fda95c0c22e4c272ce9d495c6d41638d41a62e1), [`f962255`](https://github.com/LTplus-AG/ifc-lite/commit/f9622553a354954641a91a927d02a0074b5cf328), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`80f0a39`](https://github.com/LTplus-AG/ifc-lite/commit/80f0a39a437326acdfb77f19553a93d0d0180682), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`8934d5c`](https://github.com/LTplus-AG/ifc-lite/commit/8934d5c0cb84518e68749503e4ba9f7f1be9405f), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8), [`c3d727c`](https://github.com/LTplus-AG/ifc-lite/commit/c3d727c5c3d2872a230204a313a742fe6b7400ad), [`3476a41`](https://github.com/LTplus-AG/ifc-lite/commit/3476a414a16f8cd9c801f0b52d61f8e2404db254), [`4d80942`](https://github.com/LTplus-AG/ifc-lite/commit/4d80942c2cd40bb6654bb3ebe172caf6950827e7), [`d9f0893`](https://github.com/LTplus-AG/ifc-lite/commit/d9f089396cfe4429172d852789546bc51b6203d1), [`6b45973`](https://github.com/LTplus-AG/ifc-lite/commit/6b45973e9cd74bfc4ed77430ef04cd966bd9fde5), [`c159e98`](https://github.com/LTplus-AG/ifc-lite/commit/c159e989eaea900f98b67dc88604f8f41b673c86), [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8), [`84af543`](https://github.com/LTplus-AG/ifc-lite/commit/84af543256f0b100a8755f35d3432c3b2e249140), [`2afcfbe`](https://github.com/LTplus-AG/ifc-lite/commit/2afcfbe552e340e00468cc9fa0be1ede896abf26), [`5b6c587`](https://github.com/LTplus-AG/ifc-lite/commit/5b6c5876bd79e485eb93a719b720acb4cd1c9140), [`4026ec7`](https://github.com/LTplus-AG/ifc-lite/commit/4026ec7f11fd205e08d95090f110728be5d8634b), [`91f2417`](https://github.com/LTplus-AG/ifc-lite/commit/91f2417a3776dd8efc4b2341c818a9b28b3837c9), [`8465c33`](https://github.com/LTplus-AG/ifc-lite/commit/8465c335b4a17ff54a80ffef4696e7c41a1132c8), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`7e6b50a`](https://github.com/LTplus-AG/ifc-lite/commit/7e6b50a0f4d5b2c124fc7c6b9961c1fb88fe999b), [`80872e8`](https://github.com/LTplus-AG/ifc-lite/commit/80872e8cd26d5deb43c7cd66d82ec13ffcecf8cb), [`960c166`](https://github.com/LTplus-AG/ifc-lite/commit/960c166be61401b1cf72e158719116ac86f3ecd6), [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6), [`b4f72e4`](https://github.com/LTplus-AG/ifc-lite/commit/b4f72e4b479e0c8c8da2ebda336f3a12a86c483b), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6), [`2e626dd`](https://github.com/LTplus-AG/ifc-lite/commit/2e626ddaf3c8eecf72e39943fa7da7fb41099927), [`98356b4`](https://github.com/LTplus-AG/ifc-lite/commit/98356b4e96b1dd8158b4113955a09dab1fc49613), [`3ddc22d`](https://github.com/LTplus-AG/ifc-lite/commit/3ddc22dddbe4b91d64ff2e57ca8b0d41d8d20c3b), [`0604175`](https://github.com/LTplus-AG/ifc-lite/commit/0604175a04ff712ec7382f8475ee85083c11764b), [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432), [`ab84a86`](https://github.com/LTplus-AG/ifc-lite/commit/ab84a867f3dbdb1d57765ae40ee956bc9309e95b), [`f5e4ccc`](https://github.com/LTplus-AG/ifc-lite/commit/f5e4ccc449ec74332cd4cd05e29979882dab5982), [`003cc62`](https://github.com/LTplus-AG/ifc-lite/commit/003cc6221ad8c72d6bfaa9067f278b70a9cbf60b), [`140a715`](https://github.com/LTplus-AG/ifc-lite/commit/140a7154484e187ccf91dcd71dcb4d216a65c011), [`0e81087`](https://github.com/LTplus-AG/ifc-lite/commit/0e81087a2068c683a4f2e716d156d11ad76c1ff9), [`9ab8730`](https://github.com/LTplus-AG/ifc-lite/commit/9ab87304a3a72e06cd6be5959408aba342b2dd7b), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`40d6d7a`](https://github.com/LTplus-AG/ifc-lite/commit/40d6d7a9291243f26df6c872a881752ae8890420), [`458b062`](https://github.com/LTplus-AG/ifc-lite/commit/458b0626bfa9dff2d569d17f93a37879c921529e), [`c0778da`](https://github.com/LTplus-AG/ifc-lite/commit/c0778da4bb37fa54a3f001441a2d7bc3323fb223), [`41d3089`](https://github.com/LTplus-AG/ifc-lite/commit/41d30898e8fb35dbfc0cd88ca89afdf33f3e0afb), [`643b45f`](https://github.com/LTplus-AG/ifc-lite/commit/643b45f0ff93ae07327bd912b040352de1b12b47), [`5f45282`](https://github.com/LTplus-AG/ifc-lite/commit/5f452826e363c28a3062f3d0933434f0a9b7d609), [`dead1c5`](https://github.com/LTplus-AG/ifc-lite/commit/dead1c51bec3382da8d0d4a8600645cb8dcfca6b), [`30fc397`](https://github.com/LTplus-AG/ifc-lite/commit/30fc3975b284e3ad22c9f9fffe9e882087a1d213), [`5b2721a`](https://github.com/LTplus-AG/ifc-lite/commit/5b2721a0287ebaff6e58e1c2680eefef8beefc83), [`2726dff`](https://github.com/LTplus-AG/ifc-lite/commit/2726dff972967f2d88683524a45c631f78e83d49), [`4bf465e`](https://github.com/LTplus-AG/ifc-lite/commit/4bf465eb86c1f572ea93063cbbb5637b321d2c9a), [`6efea2d`](https://github.com/LTplus-AG/ifc-lite/commit/6efea2ddc17dc679b7dc365c09a2ac41a0bd3f72), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`98e1e10`](https://github.com/LTplus-AG/ifc-lite/commit/98e1e10ca45a0322061d42e3981e0256ec117ccf), [`2c98575`](https://github.com/LTplus-AG/ifc-lite/commit/2c98575596a44ddeae61825518084a8fa7f35132), [`d49bf4e`](https://github.com/LTplus-AG/ifc-lite/commit/d49bf4ec6d77503961e41e29af20f78edb0922d0), [`ccc298a`](https://github.com/LTplus-AG/ifc-lite/commit/ccc298a212be9308c34ed8cb0ee5b3ed701f394d), [`4b7aeb6`](https://github.com/LTplus-AG/ifc-lite/commit/4b7aeb680b5a4ea8f145332aa59848f88fce8819), [`3d6f3cf`](https://github.com/LTplus-AG/ifc-lite/commit/3d6f3cf38bbf3ed7d646fb83783c79b53e2f0c71), [`faf9c47`](https://github.com/LTplus-AG/ifc-lite/commit/faf9c477d435685bb12c06e6cb83bf0cdbd520d6), [`ae6d0a4`](https://github.com/LTplus-AG/ifc-lite/commit/ae6d0a4bfbad243141ac6995c90a82ab90cfc6de), [`96b2db5`](https://github.com/LTplus-AG/ifc-lite/commit/96b2db5f61972f322d3064354de9a0db4c67f6c3), [`4e24376`](https://github.com/LTplus-AG/ifc-lite/commit/4e24376d3fc68d44bedb44c7487156467e2b6241), [`63c6987`](https://github.com/LTplus-AG/ifc-lite/commit/63c6987cd1465f3e4a54adb672a6d5084510bbeb), [`80dde27`](https://github.com/LTplus-AG/ifc-lite/commit/80dde2722663041473b7fa08deac023f8c575f33), [`7be10b1`](https://github.com/LTplus-AG/ifc-lite/commit/7be10b1aa023daf6f4597d9d093fb36f17c55b91), [`627c213`](https://github.com/LTplus-AG/ifc-lite/commit/627c213d30d9b6b216499ef3dae9be1bbc9acd3b), [`b6fb54f`](https://github.com/LTplus-AG/ifc-lite/commit/b6fb54f4b368af9da1e9eb130ab889c2847a2309), [`129a296`](https://github.com/LTplus-AG/ifc-lite/commit/129a296fb19fc5aa707f9611a71bbe177876f248), [`e9b889a`](https://github.com/LTplus-AG/ifc-lite/commit/e9b889a5e861d06418a4ec406f12a53168848273), [`5b968e3`](https://github.com/LTplus-AG/ifc-lite/commit/5b968e324892b0be230d575911470136f2046f3e), [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382), [`7d20620`](https://github.com/LTplus-AG/ifc-lite/commit/7d2062021244410358f173f1389451a197b81e9f), [`a6a01e5`](https://github.com/LTplus-AG/ifc-lite/commit/a6a01e59368cc9e11bd5d5ecf162a503f8c26d63), [`9d709ca`](https://github.com/LTplus-AG/ifc-lite/commit/9d709cafa721b778658bb682c13f5c614c0dea4f), [`87be167`](https://github.com/LTplus-AG/ifc-lite/commit/87be167b54badc92a0c3cc936ac6f10c8a9a6e6e), [`84f3825`](https://github.com/LTplus-AG/ifc-lite/commit/84f3825611681739cb11a851b3ee56541a6e833b), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`ebe76c2`](https://github.com/LTplus-AG/ifc-lite/commit/ebe76c291781b8a194642c0c01bcecc9edf13b50), [`33f57c0`](https://github.com/LTplus-AG/ifc-lite/commit/33f57c0f139f4e03473e979ecb78a29652f2ccb5), [`d9e1d84`](https://github.com/LTplus-AG/ifc-lite/commit/d9e1d84bf650e4637d96a87ddb4b11e7f3d88813), [`07a4ae0`](https://github.com/LTplus-AG/ifc-lite/commit/07a4ae010216a8692680e1864097926adabf87dd), [`7b676e7`](https://github.com/LTplus-AG/ifc-lite/commit/7b676e729a2077785ba76a0944f6f38970e7a88b), [`8be849f`](https://github.com/LTplus-AG/ifc-lite/commit/8be849f268b72a6d7b698f1d289a23556c84d34e), [`9eb8a85`](https://github.com/LTplus-AG/ifc-lite/commit/9eb8a850a76cd4971ec2e207693941abaa61934d), [`6c4592c`](https://github.com/LTplus-AG/ifc-lite/commit/6c4592c09228bb4832037577b2704905a53a2b33), [`2a19b85`](https://github.com/LTplus-AG/ifc-lite/commit/2a19b85b871efddf36aace666d41e2a5af37477d), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`f64a15f`](https://github.com/LTplus-AG/ifc-lite/commit/f64a15f21c1ca687bfc19e472489598309759a1e), [`08ca21d`](https://github.com/LTplus-AG/ifc-lite/commit/08ca21d119cb93d26516d854367f03f339f8ce04), [`9ce555c`](https://github.com/LTplus-AG/ifc-lite/commit/9ce555c823bff035e286d2e70847c715db5ba26a), [`a2e0f9d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e0f9d1076cda1c6d1f4c19a7e040bee942a051), [`313e2c4`](https://github.com/LTplus-AG/ifc-lite/commit/313e2c43aef7194cf71d3af8418fbdde25010b16), [`5d0dac3`](https://github.com/LTplus-AG/ifc-lite/commit/5d0dac3c6fb74b97c873fe82a1ef522e1c61d040), [`f2e7911`](https://github.com/LTplus-AG/ifc-lite/commit/f2e7911a34cf3d905f7628766aa192ce5e6d54cd), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61), [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617), [`081c4a6`](https://github.com/LTplus-AG/ifc-lite/commit/081c4a6583c47ca2184d4c863bedb2128f3cff2d), [`cbcb578`](https://github.com/LTplus-AG/ifc-lite/commit/cbcb578af0f5e6f317b32043e20ab4acf85278e1), [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb), [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858), [`556af23`](https://github.com/LTplus-AG/ifc-lite/commit/556af23f51f1182f0253fa1b45eb1b250eb6b0de), [`d436691`](https://github.com/LTplus-AG/ifc-lite/commit/d436691397c5dd86fcd8bf0d820da07ab6fdfea1), [`147bdb2`](https://github.com/LTplus-AG/ifc-lite/commit/147bdb28d5468bd1114b9f0da4b0a7456ea919b0), [`5f3c901`](https://github.com/LTplus-AG/ifc-lite/commit/5f3c9012a0e495a96698c142ff3d19bd62ab209d), [`0babe61`](https://github.com/LTplus-AG/ifc-lite/commit/0babe613778a5f8d5948732b8e1d5d9bafa4e78a), [`109a856`](https://github.com/LTplus-AG/ifc-lite/commit/109a85609c9d8d04f195f10d735c30e9594ffd3f), [`7406b3f`](https://github.com/LTplus-AG/ifc-lite/commit/7406b3fa6a29cb55f2a7842025690e14b0d33bdb), [`ca1572f`](https://github.com/LTplus-AG/ifc-lite/commit/ca1572ffbfa47a59b67b29e8d7f0385d6fa9639a), [`24135e8`](https://github.com/LTplus-AG/ifc-lite/commit/24135e882b7790c3a27b38027ddfa4cdbf722307), [`dd649a8`](https://github.com/LTplus-AG/ifc-lite/commit/dd649a8092dd7ecca37985368ced162667cefda4), [`01da177`](https://github.com/LTplus-AG/ifc-lite/commit/01da177ee0df416b95ee027bfaca08b6925230e4), [`4cd1427`](https://github.com/LTplus-AG/ifc-lite/commit/4cd1427c4cb8deed2da5ede2d40b356351a976be), [`4749f3f`](https://github.com/LTplus-AG/ifc-lite/commit/4749f3f5cae11a5c3868161524c137feaeb23f07), [`b78fbdf`](https://github.com/LTplus-AG/ifc-lite/commit/b78fbdffdb7ab1b62bbc8fb4b33d5a168db96ea9)]:
  - @ifc-lite/wasm@17.0.0
  - @ifc-lite/create@6.4.0
  - @ifc-lite/export@8.0.0
  - @ifc-lite/mutations@5.0.0
  - @ifc-lite/viewer-core@0.3.3
  - @ifc-lite/geometry@11.0.0
  - @ifc-lite/sandbox@4.2.0
  - @ifc-lite/collab@0.11.2
  - @ifc-lite/extensions@0.14.0
  - @ifc-lite/query@2.5.9
  - @ifc-lite/bcf@6.2.1
  - @ifc-lite/cache@3.9.1
  - @ifc-lite/clash@4.0.0
  - @ifc-lite/ids@4.1.0
  - @ifc-lite/ifcx@5.0.0
  - @ifc-lite/parser@11.5.0
  - @ifc-lite/sdk@12.0.0
  - @ifc-lite/flow-nodes@0.15.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/oci@0.3.1
  - @ifc-lite/rhino3dm@0.2.1
  - @ifc-lite/ai@0.2.5
  - @ifc-lite/flow@0.10.0
  - @ifc-lite/ids-authoring@0.4.0
  - @ifc-lite/rules@0.8.15
  - @ifc-lite/encoding@2.5.1
  - @ifc-lite/diff@0.13.13
  - @ifc-lite/merge@0.5.3

## 0.38.0

### Minor Changes

- [#12721](https://github.com/LTplus-AG/ifc-lite/pull/12721) [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3) Thanks [@louistrue](https://github.com/louistrue)! - `model_door_topology` accepts `door` to return one door with every authored boundary, so a page that lists fewer boundaries than `authored_boundary_count` can be followed up. The WASM `doorTopology` docs state that callers pass no endpoints or two positive integer space IDs. Fractional and out-of-range endpoint IDs now throw.

- [#12570](https://github.com/LTplus-AG/ifc-lite/pull/12570) [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in sampled room occupancy, shared-wall inference, and stair and ramp endpoints. Spatial routing can traverse eligible vertical connectors alongside hosted doors.

### Patch Changes

- [#12646](https://github.com/LTplus-AG/ifc-lite/pull/12646) [`14b59ed`](https://github.com/LTplus-AG/ifc-lite/commit/14b59ed48d274cf0bffa54f4e56fe3ef909d10ad) Thanks [@louistrue](https://github.com/louistrue)! - Unedited full exports from IFC4 or IFC4X3 to IFC2X3 convert straight indexed poly curves to polylines. Exports with `visibleOnly: true`, applied edits, a subset of entities, or geometry excluded skip the indexed-curve source pre-pass, as do delta-only and merge exports. An IfcIndexedPolyCurve whose Segments are absent or only IfcLineIndex is written as an IfcPolyline of IfcCartesianPoint, 2D or 3D as its point list is, with one shared point per index used and the point list omitted once nothing else names it. A curve with an IfcArcIndex segment has no exact IFC2X3 polyline and is refused with that reason. The export warnings, and the conversion loss preview that `ifc-lite convert` and the MCP tools check first, say how many curves became polylines and name any `SelfIntersect` flag or point-list `TagList` dropped. The loss report lists curves written with nothing lost in a new `converted` field, which `hasLoss` ignores; MCP `model_convert` returns them in a `converted` field beside `lossReport`. `analyzeConversionLoss` takes `{ sourcePrePasses: false }` for an export that runs no source pre-pass; MCP `model_merge` passes it, so a merge still refuses these curves up front rather than partway through.
- Updated dependencies [[`c3da06e`](https://github.com/LTplus-AG/ifc-lite/commit/c3da06e7ec70bb257ce966855afdf7419fe93ded), [`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`dbad45b`](https://github.com/LTplus-AG/ifc-lite/commit/dbad45bbd8fdbb873722ddfc760528a5655ebc32), [`94d4861`](https://github.com/LTplus-AG/ifc-lite/commit/94d48617f9f29998f77c783cba8f48d812dbb603), [`14b59ed`](https://github.com/LTplus-AG/ifc-lite/commit/14b59ed48d274cf0bffa54f4e56fe3ef909d10ad), [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`2ae7138`](https://github.com/LTplus-AG/ifc-lite/commit/2ae71385c834ecd399d72a5e1fad4ffc5b1618c6)]:
  - @ifc-lite/cache@3.9.0
  - @ifc-lite/geometry@10.1.0
  - @ifc-lite/parser@11.4.3
  - @ifc-lite/sdk@11.2.0
  - @ifc-lite/wasm@16.0.0
  - @ifc-lite/ifcx@4.8.1
  - @ifc-lite/export@7.2.0
  - @ifc-lite/mutations@4.2.3
  - @ifc-lite/ids@4.0.10
  - @ifc-lite/ids-authoring@0.3.18
  - @ifc-lite/rules@0.8.14
  - @ifc-lite/clash@3.2.4
  - @ifc-lite/diff@0.13.12
  - @ifc-lite/viewer-core@0.3.2

## 0.37.0

### Minor Changes

- [#12569](https://github.com/LTplus-AG/ifc-lite/pull/12569) [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767) Thanks [@louistrue](https://github.com/louistrue)! - Expose hosted door topology and minimum-door routes from IFC STEP models. Door evidence includes inferred rooms and authored boundary references, and route queries exclude disputed pairs. Routing requires clear passage through the host, and found and missing routes report whether the door analysis reached its work limit.

### Patch Changes

- [#12528](https://github.com/LTplus-AG/ifc-lite/pull/12528) [`4eb903f`](https://github.com/LTplus-AG/ifc-lite/commit/4eb903f5b5ffe1652ead315b66e706f3f438543d) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Deleting a wall, door or other product no longer leaves records that only it
  used, each invalid in the exported file. Its shape, its placement, an opening
  that voided it (with that opening's own shape and placement) and a material
  layer set usage that only it was associated with are removed with it. A door
  or window that filled the removed opening stays and only loses its fill
  relationship. Undo of the delete restores every one of those records and redo
  removes them again. `bim.store.removeEntity`, the MCP `entity_delete` tool, the
  CLI and the viewer delete all go through the new `removeProductInStore`.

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
- Updated dependencies [[`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102), [`2630abe`](https://github.com/LTplus-AG/ifc-lite/commit/2630abef38182a8589632956772926b6b84b8c5e), [`4b387c4`](https://github.com/LTplus-AG/ifc-lite/commit/4b387c4b9c16f99a8f987cfb002dabf7c4937e02), [`4eb903f`](https://github.com/LTplus-AG/ifc-lite/commit/4eb903f5b5ffe1652ead315b66e706f3f438543d), [`676905f`](https://github.com/LTplus-AG/ifc-lite/commit/676905fd9a217a1490781674d21820ac946caca0), [`973dd61`](https://github.com/LTplus-AG/ifc-lite/commit/973dd61a7974e28902fe8d3004ac477cc88254ac), [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`ca9ba3a`](https://github.com/LTplus-AG/ifc-lite/commit/ca9ba3ad41aeafb7b2e0a94e2de9f8b91d4d5ffc), [`3c22a74`](https://github.com/LTplus-AG/ifc-lite/commit/3c22a746c353155c3b82bb3e62765941716f2d3c), [`0fd9dc4`](https://github.com/LTplus-AG/ifc-lite/commit/0fd9dc43e7be1bc0c9f1cbbf99d105b1e7bef543), [`63b0cef`](https://github.com/LTplus-AG/ifc-lite/commit/63b0cef669d38ea692e49db9d21bd16734caa2c3), [`4af85d0`](https://github.com/LTplus-AG/ifc-lite/commit/4af85d056317dadf2b0195efc1a8423299b16747), [`eb2d009`](https://github.com/LTplus-AG/ifc-lite/commit/eb2d0097de9069e2707271655540fa9a3fb144c2), [`e6cc118`](https://github.com/LTplus-AG/ifc-lite/commit/e6cc11838c97d853929ff8ef6e2fd445efb03da7), [`1c7b954`](https://github.com/LTplus-AG/ifc-lite/commit/1c7b95444303cbab253d893201c8d0420d9effa0), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767), [`6a05149`](https://github.com/LTplus-AG/ifc-lite/commit/6a05149fb003b5aeafaef6817ac0cfb4ee2b07bb), [`2611bea`](https://github.com/LTplus-AG/ifc-lite/commit/2611bea37407cc2bdff9365e888d8d857df43632), [`36e5633`](https://github.com/LTplus-AG/ifc-lite/commit/36e5633a6d31a36a79c34c769ab2dd4d4586c515), [`fa1fd8a`](https://github.com/LTplus-AG/ifc-lite/commit/fa1fd8ab4678ee426fecb15ee6ec151e810cebee)]:
  - @ifc-lite/extensions@0.13.0
  - @ifc-lite/ids@4.0.8
  - @ifc-lite/sandbox@4.1.0
  - @ifc-lite/sdk@11.1.0
  - @ifc-lite/export@7.1.2
  - @ifc-lite/wasm@15.0.0
  - @ifc-lite/create@6.3.0
  - @ifc-lite/parser@11.4.1
  - @ifc-lite/geometry@10.0.0
  - @ifc-lite/query@2.5.8
  - @ifc-lite/ifcx@4.8.0
  - @ifc-lite/merge@0.5.2
  - @ifc-lite/mutations@4.2.2
  - @ifc-lite/flow-nodes@0.14.2
  - @ifc-lite/ids-authoring@0.3.16
  - @ifc-lite/rules@0.8.12
  - @ifc-lite/clash@3.2.3
  - @ifc-lite/diff@0.13.11
  - @ifc-lite/viewer-core@0.3.1
  - @ifc-lite/cache@3.8.4

## 0.36.0

### Minor Changes

- [#12203](https://github.com/LTplus-AG/ifc-lite/pull/12203) [`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314) Thanks [@louistrue](https://github.com/louistrue)! - A blank user ('' or whitespace only) is no longer treated as a person. The library functions treat one as absent and never throw for it; the app boundaries (CLI flags, MCP tool inputs, viewer operations) refuse it with a clear error.
  
  - `@ifc-lite/mcp`: `MCPServer` drops a blank `AuthScope.user`, so the caller is anonymous. Remote BCF publication refuses it (`PERMISSION_DENIED`) instead of opening a journal for it, it no longer matches a blank reviewer entry (its reviews are unowned, like any caller without a user), and layer provenance records `mcp-agent` instead of the blank name. `request_review` refuses a blank reviewer, and the BCF tools refuse a blank `author` / `modified_by` (`INVALID_INPUT`).
  - `@ifc-lite/bcf`: `createBCFTopic`, `createBCFComment` and `updateTopicStatus` record the default author `ifc-lite` when given a blank one, and `createBCFFromIDSReport` uses its default author; none of them throw. New export `namesAuthor(author)` is that rule, for callers that want to refuse a blank author themselves. Reading an archive is unchanged: a BCF 2.1 file's own blank author is still kept as written.
  - `@ifc-lite/ifcx`: `createProvenanceManifest` records a blank `author.principal` as `unknown` instead of keeping the blank name (an empty one used to throw). Stored manifests are not rewritten.
  - `@ifc-lite/cli`: `bcf create` and `bcf add-comment` exit with a usage error on a blank `--author`, and `layer publish`, `merge`, `revert` and `rebase` on a blank `--principal`. `layer rebase` of a layer whose stored principal is blank authors the result as `--principal` (or the default principal) instead of keeping the blank name, and the default principal skips a blank `USER`/`USERNAME`.
  - `@ifc-lite/viewer`: the `bcf.author` operation and the MCP playground's BCF tools refuse a blank author, Flow publish treats a stored blank layer author as absent, a blank author saved earlier falls back to the default, and a layer review exported with a blank topic author is written as `anonymous`.
  - `@ifc-lite/collab`, `@ifc-lite/merge`: a published, merge or revert layer's header `author` now comes from its manifest, so a blank principal reads `unknown` in both.

### Patch Changes

- Updated dependencies [[`501e0b5`](https://github.com/LTplus-AG/ifc-lite/commit/501e0b5589a73a4959063da2fabc1fedbb0a44e8), [`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314), [`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6), [`f961878`](https://github.com/LTplus-AG/ifc-lite/commit/f96187893032cea9f8dd5ff9e4d05d64f742dae8), [`8fc9e9f`](https://github.com/LTplus-AG/ifc-lite/commit/8fc9e9ff3efeb1a5aa2f4929211afadeeaa9ba71), [`587149c`](https://github.com/LTplus-AG/ifc-lite/commit/587149c4c155dfdad56a14fa4798e2a001bf0b41), [`dc1dafb`](https://github.com/LTplus-AG/ifc-lite/commit/dc1dafbba863b4f4894645741c4e78b44a6b7baf), [`1080897`](https://github.com/LTplus-AG/ifc-lite/commit/10808974b893aa570c5934b9fb445ac279a8eb0c), [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1), [`f69ef87`](https://github.com/LTplus-AG/ifc-lite/commit/f69ef87384d482bf19de0e80693491cec7151d44), [`f87680d`](https://github.com/LTplus-AG/ifc-lite/commit/f87680dd8d2b8784811bdf532a525232d8de9895), [`8a195ae`](https://github.com/LTplus-AG/ifc-lite/commit/8a195ae3c5839a8ed7aec300fe168032c8088488)]:
  - @ifc-lite/export@7.1.0
  - @ifc-lite/bcf@6.2.0
  - @ifc-lite/ifcx@4.7.2
  - @ifc-lite/collab@0.11.1
  - @ifc-lite/merge@0.5.1
  - @ifc-lite/geometry@9.1.0
  - @ifc-lite/wasm@14.2.0
  - @ifc-lite/data@7.2.0
  - @ifc-lite/parser@11.3.0
  - @ifc-lite/rules@0.8.10
  - @ifc-lite/ids@4.0.6
  - @ifc-lite/clash@3.2.2
  - @ifc-lite/cache@3.8.3
  - @ifc-lite/mutations@4.2.1
  - @ifc-lite/sdk@11.0.1
  - @ifc-lite/diff@0.13.9
  - @ifc-lite/ids-authoring@0.3.14

## 0.35.0

### Minor Changes

- [#11930](https://github.com/LTplus-AG/ifc-lite/pull/11930) [`15a15c6`](https://github.com/LTplus-AG/ifc-lite/commit/15a15c6c3d309794510550dcbbf8d32db132162a) Thanks [@louistrue](https://github.com/louistrue)! - Breaking: remove the `viewer_show_ui` and `viewer_ui_events` aliases, unlisted since 0.32 and callable through 0.34. Calls now fail as unknown tools in 0.35; use `tab_show_ui` and `tab_ui_events` to control the paired tab.

- [#12105](https://github.com/LTplus-AG/ifc-lite/pull/12105) [`de8a02d`](https://github.com/LTplus-AG/ifc-lite/commit/de8a02d1c646d9e33bc3f186bbbd5c40e7c1af90) Thanks [@louistrue](https://github.com/louistrue)! - Serve MCP 2026-07-28 next to the 2025 revisions. A request whose `_meta` names `2026-07-28` is answered without `initialize`, `server/discover` lists the revision, and `SUPPORTED_PROTOCOL_VERSIONS` now includes it (`initialize` still answers with a 2025 revision). Over HTTP those requests carry no `Mcp-Session-Id`: one server per principal holds their loaded models. A principal is the scope the authenticator returns, compared like a 2025 session's; the CLI gives every token its own, so CLI tokens never share. A scope with neither `user` nor `session` (blank or non-string counts as none) is refused with `-32022` listing the 2025 revisions, so such callers fall back to `initialize`. Those requests must send `MCP-Protocol-Version`, `Mcp-Method` and a matching `Mcp-Name`. 2025 clients keep `initialize`, sessions and `logging/setLevel`. Not served for 2026-07-28 yet: `subscriptions/listen` (no change notifications) and log forwarding.

### Patch Changes

- [#12115](https://github.com/LTplus-AG/ifc-lite/pull/12115) [`54da88c`](https://github.com/LTplus-AG/ifc-lite/commit/54da88c54fc5fd90456cdb927d149778793b68cc) Thanks [@louistrue](https://github.com/louistrue)! - Export tools (`export_ifc`, `export_csv`, `export_json`, `export_glb`, `export_obj`, `export_ifcx`, `export_usd`, `export_3dm`) create missing parent directories of `file_path` instead of failing with a raw `ENOENT`. The path is still checked against the allowed roots first.
- Updated dependencies [[`bba0340`](https://github.com/LTplus-AG/ifc-lite/commit/bba03408b8b8108dd3f339481d57f31bb431503e), [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`12c103b`](https://github.com/LTplus-AG/ifc-lite/commit/12c103b17d792e139a260b973124f0247dbb90a5), [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`de44ef4`](https://github.com/LTplus-AG/ifc-lite/commit/de44ef4ee5e9aaee8452261029452bbd7e5217c8), [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242), [`f5813dd`](https://github.com/LTplus-AG/ifc-lite/commit/f5813ddc520d451ac9f8bf55d586ae4c6826fd8b), [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`7ed3cef`](https://github.com/LTplus-AG/ifc-lite/commit/7ed3cef12e318236109543c00a69cd791cc4684e), [`b2cf69d`](https://github.com/LTplus-AG/ifc-lite/commit/b2cf69d832a8ee2d4bc2b138d979d4ab031a4953), [`4765d03`](https://github.com/LTplus-AG/ifc-lite/commit/4765d03cb2489488aeb7b633090b8c3c47e8cf6b)]:
  - @ifc-lite/bcf@6.1.0
  - @ifc-lite/clash@3.2.1
  - @ifc-lite/encoding@2.5.0
  - @ifc-lite/ids@4.0.5
  - @ifc-lite/parser@11.2.0
  - @ifc-lite/export@7.0.1
  - @ifc-lite/wasm@14.1.0
  - @ifc-lite/rules@0.8.9
  - @ifc-lite/flow-nodes@0.14.1
  - @ifc-lite/flow@0.9.1
  - @ifc-lite/ids-authoring@0.3.13
  - @ifc-lite/diff@0.13.7

## 0.34.2

### Patch Changes

- Updated dependencies [[`ea6a034`](https://github.com/LTplus-AG/ifc-lite/commit/ea6a0348dc7b05fd5282be053a59a4fb3b0a13a5)]:
  - @ifc-lite/flow-nodes@0.14.0

## 0.34.1

### Patch Changes

- [#12004](https://github.com/LTplus-AG/ifc-lite/pull/12004) [`5faf4ef`](https://github.com/LTplus-AG/ifc-lite/commit/5faf4ef2aed6723e880f185da364d97534e9e5d2) Thanks [@louistrue](https://github.com/louistrue)! - Fix publishing the MCP package by pinning its `esbuild` development dependency instead of using an undefined workspace catalog entry.
- Updated dependencies [[`11be9e6`](https://github.com/LTplus-AG/ifc-lite/commit/11be9e67c77e4ec58b3d5fd95dda136082120eac), [`136e57c`](https://github.com/LTplus-AG/ifc-lite/commit/136e57c5344406699a0ae715cf34ecf1b85c4c37), [`475783a`](https://github.com/LTplus-AG/ifc-lite/commit/475783a7941d4cf0b656214c8d702565e5de1b9d), [`e04d0e4`](https://github.com/LTplus-AG/ifc-lite/commit/e04d0e4514d26b129318316011364378c53c42ce), [`82ec67a`](https://github.com/LTplus-AG/ifc-lite/commit/82ec67a330192ed20395dedfbf3496a7e4d00fab)]:
  - @ifc-lite/clash@3.2.0
  - @ifc-lite/ids@4.0.4
  - @ifc-lite/parser@11.1.1
  - @ifc-lite/flow-nodes@0.13.0
  - @ifc-lite/ids-authoring@0.3.12
  - @ifc-lite/rules@0.8.8

## 0.34.0

### Minor Changes

- [#11920](https://github.com/LTplus-AG/ifc-lite/pull/11920) [`a3a495b`](https://github.com/LTplus-AG/ifc-lite/commit/a3a495bdf03e23aa29cb3040016a545831089857) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking:** `@ifc-lite/mcp` and `@ifc-lite/cli` now require Node 20 or newer (previously Node 18).
  
  The MCP wire protocol now runs on the official TypeScript SDK (`@modelcontextprotocol/server` 2.x). Tools, scopes, read-only mode, validation and the error envelope are unchanged. Spec-driven differences: a cancelled request gets no response (over HTTP in JSON mode the POST answers -32800; an SSE stream just ends); requests other than `ping` before `initialize` answer -32600 (was -32002; `ping` returns `{}`, and a method the server does not offer still answers -32601); a missing resource answers -32602 with `data.uri` (was -32002; the SDK sends -32602 on every revision, which 2026-07-28 requires and clients SHOULD accept on older ones; and `JsonRpcErrorCode.ResourceNotFound` is gone; `ServerNotInitialized` is now -32600); a request missing required params, or with malformed params, answers -32602 (was -32603); a request whose envelope the SDK refuses (null or fractional id, array params) or whose envelope has extra top-level members answers -32600; requests still in flight when the connection closes answer -32603; members a content block does not define in the spec are dropped from tool results; a method whose capability the server does not advertise answers -32601 (hosts passing a partial `capabilities` lose resources/* or prompts/* they did not list, and resources/subscribe needs `resources.subscribe`); an unknown method answers the SDK's plain "Method not found"; a detached server refuses requests with -32603 until attached again; a server detached and attached starts a new connection (uninitialized, no subscriptions, no log level).

### Patch Changes

- Updated dependencies [[`8121dc1`](https://github.com/LTplus-AG/ifc-lite/commit/8121dc1f7a72090ac32f03f02cbf1e7643381007)]:
  - @ifc-lite/ids@4.0.3
  - @ifc-lite/ids-authoring@0.3.11
  - @ifc-lite/rules@0.8.7

## 0.33.0

### Minor Changes

- [#11797](https://github.com/LTplus-AG/ifc-lite/pull/11797) [`e3432ad`](https://github.com/LTplus-AG/ifc-lite/commit/e3432ade5063fd9c3d7e5579890b14f64fd8540e) Thanks [@louistrue](https://github.com/louistrue)! - Align the IFC catalog, viewer renderer and MCP consumer on A2UI web core 0.16.1
  and preserve the shared Zod 3 schema dialect under the workspace's Zod 4 version.
  The v1.0 catalog now requires `TextField.value` and omits the explicit
  `unevaluatedProperties: false` restriction from the eight IFC component schemas.

- [#11660](https://github.com/LTplus-AG/ifc-lite/pull/11660) [`f69ce23`](https://github.com/LTplus-AG/ifc-lite/commit/f69ce2390b55e107811f51591b7a54fa2639f763) Thanks [@louistrue](https://github.com/louistrue)! - `--bridge` now adds the paired browser tab to the normal stdio server instead of replacing it. Headless tools, resources, prompts and file arguments stay; the tab's tools are added as `tab_<name>` when it pairs and removed when it disconnects (`model_audit` runs on a model loaded here, `tab_model_audit` in the tab). Breaking for `--bridge` clients that call tools by fixed name: the tab's tools moved under the prefix, and the surface tools are now `tab_show_ui` and `tab_ui_events` (the 0.32 names `viewer_show_ui` and `viewer_ui_events` still work, unlisted, until 0.34). With the default port nothing is bound until the agent first calls `bridge_status`, and when 21517 is taken (a second session) the bridge uses the next free port and puts it in the pairing link; an explicit `--bridge-port` does not fall back. A tab's UI event is accepted only for a surface the agent showed it; a prompt the agent did not write there is marked `promptVerified: false` and quoted as data on the channel.

- [#11547](https://github.com/LTplus-AG/ifc-lite/pull/11547) [`c5bd682`](https://github.com/LTplus-AG/ifc-lite/commit/c5bd682380931030daabefc9dd4e9fa27bd2d3e8) Thanks [@louistrue](https://github.com/louistrue)! - Fix the MCP server's command line and read-only mode ([#11534](https://github.com/LTplus-AG/ifc-lite/issues/11534)).
  
  - `model_load` and `model_unload` need `read` scope instead of `mutate`, so `--read-only` servers and read-only tokens can open models. `--allow` still bounds which files. `model_load` refuses an id outside the token's model allowlist.
  - `ifc-lite-mcp --transport http` honours `--allow`. File arguments over HTTP still load nothing (each HTTP session starts empty and loads models with `model_load`), but both entry points now say so on stderr instead of ignoring them silently.
  - `--token` is repeatable as documented, and the new repeatable `--read-only-token` registers tokens with the `--read-only` preset: no model edits, while export and flow-checkpoint tools still write files under the allowed roots. A token cannot use another token's session. A value flag never takes a following argument that starts with `--` (`--token --read-only`, or a misspelled `--read-onli`): that is a usage error. Pass such a value as `--token=--…`.
  - An HTTP server with no token no longer gives every caller `admin` scope. Anonymous callers get `read`, `validate`, `mutate` and `export` (the `--read-only` preset under `--read-only`); `admin` needs a `--token`. stdio is unchanged.
  - Unknown flags print a warning on stderr. `--federate`, which never did anything, now warns too.
  - `ifc-lite mcp` runs the same code as `ifc-lite-mcp` through the new `@ifc-lite/mcp/cli-main` subpath (`runMcpCli`, `mcpHelpText`), so it gains the bridge flags, `--allow-origin` and the new token flags. With no files it starts an empty stdio session when stdin is not a terminal (an MCP client), and still prints help when run bare in a terminal.
  - `--help` prints the Claude Desktop config path for the current OS.
  - `model_unload` is marked `destructiveHint`, and checks the model allowlist before saying whether a model is loaded.
  - `CliOptions` replaces `token` with `tokens` and `readOnlyTokens`, drops `federate` and `bridgeMissingOperand` (a missing bridge value is now in `errors`), and adds `warnings` and `errors`; `bridge` is now required. `MCP_SUBCOMMAND_UNSUPPORTED_FLAGS` and `isMcpValueFlag` are removed. `--port` and `--viewer-port` must be integers from 0 to 65535.
  - The Claude Code plugin runs `@ifc-lite/mcp@0` instead of whatever npm has, so a 1.0 cannot change it underneath. Releases before 0.32.0 ignore `--channel`.
  - `--flag=value` works for every value flag. An unknown `--flag=value` is reported by its name only, and a value on a boolean flag (`--read-only=true`) is a usage error.
  - Files with the same name passed together (`arch/model.ifc struct/model.ifc`) load as `model` and `model_2`; before, the second replaced the first.
  - With `--allow`, files passed on the command line go through the same path policy as `model_load`: real paths, either spelling of a root, and protected home entries. A symlink inside an allowed directory that points outside it is refused. A preload that fails names the argument by position and a reason, such as an errno code (`ENOENT`, `EACCES`...), `outside --allow`, `protected home path` or `not a readable IFC file`, never the path.
  - `model_unload`, and a `model_load` that would replace a model, refuse when that model has unsaved edits and the caller lacks `mutate` (a session narrowed after editing cannot discard the edits). The loader opens files without blocking and refuses anything that is not a regular file, so a FIFO cannot hang a load.

- [#11623](https://github.com/LTplus-AG/ifc-lite/pull/11623) [`96e3cbb`](https://github.com/LTplus-AG/ifc-lite/commit/96e3cbbdc96250426966346a278f75596fcce309) Thanks [@louistrue](https://github.com/louistrue)! - Expose CityJSON, CityJSONSeq, Honeybee, Dragonfly, JSON-LD and binary glTF exports in MCP. Apply storey, property and limit filters on isolating exports. Share Rust export calls between the CLI and MCP.

- [#11621](https://github.com/LTplus-AG/ifc-lite/pull/11621) [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41) Thanks [@louistrue](https://github.com/louistrue)! - Load IFCX files and trusted OCI model references in MCP. Share the IFCX tabular-store adapter with the viewer and the OCI model client with the CLI.

- [#11580](https://github.com/LTplus-AG/ifc-lite/pull/11580) [`bb2d002`](https://github.com/LTplus-AG/ifc-lite/commit/bb2d002b48831d07e9a98201af5de09a960a1eda) Thanks [@louistrue](https://github.com/louistrue)! - New `ifc-lite-mcp install --client <claude-code|claude-desktop|cursor|vscode>` (also `ifc-lite mcp install`). It adds the server to the client's config, merging into an existing file with a backup, or runs `claude mcp add` / `code --add-mcp`. `--dry-run` prints the JSON or command, `--scope project` targets the current directory. Both commands dispatch through the shared MCP CLI runtime.
  
  Claude Code `--force` backs up and atomically updates the selected config file while preserving custom server settings such as `env`.
  
  File-based updates create backups under the installer lock and recheck the config before replacement. The lock coordinates IFClite installers, and concurrent external edits can still race the final rename.

- [#11622](https://github.com/LTplus-AG/ifc-lite/pull/11622) [`bd51038`](https://github.com/LTplus-AG/ifc-lite/commit/bd5103847a0fa5b2ae928ac4c34ce19a954c9c56) Thanks [@louistrue](https://github.com/louistrue)! - Expose model statistics, geometry diagnostics and delivery recipes through MCP. Share the calculation and recipe evaluation with the CLI.

- [#11583](https://github.com/LTplus-AG/ifc-lite/pull/11583) [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f) Thanks [@louistrue](https://github.com/louistrue)! - MCP: add `model_merge`, `model_convert`, `model_extract`, `model_anonymize`, `model_simplify` and `model_lod`, the CLI's model transforms. Each writes to `file_path` (replacing a file already there, never a loaded model's source) and declares a title, annotations and an `outputSchema`; tools can now declare `outputSchema` in `tools/list`.
  
  `@ifc-lite/export` now holds the raw STEP subset engine behind `ifc-lite extract-entities` (`parseStep`, `selectSubsetSeeds`, `buildSubset`, `serializeSubset`, and `SubsetSelectionError` for selectors that match nothing), so the CLI and MCP share one implementation.
  
  `ifc-lite extract-entities --storey` now matches the storey's decoded Name exactly, then its LongName (doubled quotes, `\X2\` escapes and raw UTF-8 included), instead of any quoted text in the record, refuses a name two storeys share, reads a bare number that is no storey id as a name, and selects the storey plus its elements by spatial ownership: contained in it or in a space it aggregates (openings and assembly parts follow their host), with the placement chain deciding only for elements no storey owns. Elements assigned to one storey stay with that storey even if another storey shares its placement. Unassigned elements can match both.
  
  The subset parser treats `/* */` comments as trivia (between records, inside records and around references), finds `DATA;` outside header strings, and reads a record that follows `DATA;` on the same line. Void, fill and projection relations are kept with their host.
  
  The parser exports `detectSchemaVersion` for header-based schema resolution without a full parse. CLI extraction uses this resolver for subtype and placement selection.

- [#11542](https://github.com/LTplus-AG/ifc-lite/pull/11542) [`c7f4de5`](https://github.com/LTplus-AG/ifc-lite/commit/c7f4de53eb26e495ee0c74b299aa9c5ed2651844) Thanks [@louistrue](https://github.com/louistrue)! - The MCP wire protocol now matches what the server does ([#11535](https://github.com/LTplus-AG/ifc-lite/issues/11535)).
  
  - `PROTOCOL_VERSION` is `2025-11-25`. `2025-11-05` was never an MCP revision and is no longer negotiated; such clients get `2025-11-25`.
  - Prompt messages use only `user` and `assistant` roles.
  - `logging/setLevel` works: server log lines at or above the level go to the client as `notifications/message`. Nothing is sent before a level is set.
  - `notifications/resources/list_changed` is sent when the loaded models change (new optional `ModelRegistry.onChange`; registries without it are checked after each tool call), and `notifications/tools/list_changed` when `setScope` changes the visible tools.
  - New `resources/templates/list`; the entity URI is listed there instead of as a resource with literal braces.
  - `ResourceLink` is the spec `resource_link` content type. `EmbeddedResource` is unchanged.
  - A resource that is not found answers `-32002` and an unknown prompt name `-32602`, as the MCP spec lists them, instead of `-32603`. `logging/setLevel` answers `-32601` when the server does not advertise logging.
  - Tool definitions carry scope at `_meta["ifc-lite/scope"]` instead of a top-level `scope` field. `ToolDefinition.scope` is gone.
  - `export_pdf_report` and `gherkin_check` are removed. Both always failed.
  - `MCPServer.notify()` drops notifications until the client has initialized, and a sink that throws or rejects is logged instead of failing the caller.
  - Tool error text now includes the hint, for clients that ignore `structuredContent`.
  - `initialize` instructions describe the real workflows, and `ifc-lite://server/manifest` lists the tools this session may call.

- [#11638](https://github.com/LTplus-AG/ifc-lite/pull/11638) [`4db4f62`](https://github.com/LTplus-AG/ifc-lite/commit/4db4f6258bc22927a4d51bd4b787c459797859c0) Thanks [@louistrue](https://github.com/louistrue)! - Add `script_run` and `script_run_mutate`: run JavaScript against the `bim` SDK in the `@ifc-lite/sandbox` QuickJS sandbox, with `timeout_ms` and `memory_mb` limits. `script_run` has no `bim.mutate`, `bim.store`, `bim.export` or `bim.create`; `script_run_mutate` is hidden under `--read-only` and gets `bim.export` and `bim.create` only when the token also holds the `export` scope; both tools need `read`, and `script_run_mutate` also needs `mutate`. Script code runs synchronously on the server's event loop, so other requests wait while it runs; `timeout_ms` tops out at 30 s. Neither gets network, files or viewer access. Tools can now declare an `outputSchema`, advertised in `tools/list`; when that schema excludes errors, an error result carries its `{ code, message, details, hint }` envelope in the text block instead of `structuredContent`, so clients that validate it against the schema still see the error.
  
  Add an opt-in sandbox bridge mode for callers that pre-serialize dumped arguments. The MCP script tools use it to deliver the same JSON data checked inside the script realm.

- [#11550](https://github.com/LTplus-AG/ifc-lite/pull/11550) [`33c3ffa`](https://github.com/LTplus-AG/ifc-lite/commit/33c3ffaa92a2f4895e204174f791c6e1ddfa6b71) Thanks [@louistrue](https://github.com/louistrue)! - Every tool in the default registry now has a `title` and all four MCP annotation hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so clients can auto-approve reads and warn before deletes, overwrites or file writes. Following the spec (`destructiveHint: false` means additive only), setters that replace a value are marked destructive. Tool definitions accept `outputSchema` and `icons` and pass them through `tools/list`; the protocol types export `Icon`.
  
  Browser integrations can import `validateInput` from `@ifc-lite/mcp/browser`. Input validation now enforces `oneOf`, `$ref`/`$defs`, `const`, `pattern`, `uniqueItems` and schema-valued `additionalProperties`. A test fails if any tool schema uses a keyword the validator does not enforce, and every schema must compile under ajv 2020-12 strict mode.
  
  `ids_apply_ops` advertises a compact op list (`kind` enum, `opId`, `payload`) with a generated per-kind field summary. The full op schema moved to the resource `ifc-lite://schemas/ids-ops-v1.json`; the handler still checks every op against it. The full `tools/list` response, including the six model-transform tools, fits within 149,000 bytes. The catalog test also checks the original 135,000-byte budget for the other tools.
  
  Descriptions of `storey_plan_add`, `bcf_publication_check` and `ids_write` now say what they really do (read-only dry run, local record with a read-only server call, XML returned with no file written).
  
  Bridge tab schemas: `$ref`, a non-array `anyOf`/`oneOf`, a non-boolean `uniqueItems` and a `pattern` that does not compile are refused at hello/update (the server would otherwise throw on every call), and so is an empty `oneOf` (it matches nothing). For tab schemas `pattern` and `oneOf` are published but checked by the tab; `const`, `uniqueItems` and the other enforced keywords now apply to them too (a duplicate id under `uniqueItems: true` is refused before it reaches the tab). A defect in a schema (bad `$ref`, uncompilable `pattern`) now comes back as `INVALID_INPUT` naming the schema problem, not a JSON-RPC internal error. A root `oneOf` is stripped from advertised schemas like a root `anyOf`.
  
  `room_command` now enforces the `uniqueItems` it always declared on `command.expressIds`: a call with duplicate ids fails with `INVALID_INPUT`.

- [#11674](https://github.com/LTplus-AG/ifc-lite/pull/11674) [`1895d1f`](https://github.com/LTplus-AG/ifc-lite/commit/1895d1f6e95295ff9d04562ecf196153d1bae5be) Thanks [@louistrue](https://github.com/louistrue)! - Support verified viewer pairing and read-only resumption after reloading a paired tab. Report refused surface actions to the viewer.

- [#11532](https://github.com/LTplus-AG/ifc-lite/pull/11532) [`7917990`](https://github.com/LTplus-AG/ifc-lite/commit/79179903377a4fbd30d21ed867660c444f8c4d22) Thanks [@louistrue](https://github.com/louistrue)! - The local viewer server (`ifc-lite view`, the MCP `--viewer`) listens on 127.0.0.1 only. It refuses requests whose Host is not `localhost`, `127.0.0.1` or `[::1]`, which blocks DNS rebinding, and refuses requests sent from pages on other sites. Opening the viewer page itself from a link or an IDE preview still works, and a `frame-ancestors` policy keeps other sites from framing it (only pages opened as `localhost` or `127.0.0.1`, and desktop VS Code-family preview panes, may embed it; see https://ifclite.dev/docs/guide/viewer-api/). For requests, pages served from any local port count as local, and browsers without Fetch Metadata (Safari before 16.4) can still embed its read routes. Before, it listened on every interface and ran `/api/command`, `/api/create` and `/api/clear-created` for any page that posted to it. The CLI and the MCP server now dial `127.0.0.1` instead of `localhost`, so they still connect where `localhost` resolves to `::1` first.
  
  To open the viewer from another machine, start `ifc-lite view model.ifc --port 3456 --no-open` on the host. From your machine, run `ssh -L 3456:127.0.0.1:3456 host` and open `http://127.0.0.1:3456` locally. A published container port (`docker run -p 3456:3456`) no longer reaches a viewer inside the container, because it listens on the container's own loopback; use host networking (`--network host` on Linux) or forward the port inside the container. A hosted forward such as GitHub Codespaces is refused too, because it sends its own Host name. There is no opt-out yet.

### Patch Changes

- [#11619](https://github.com/LTplus-AG/ifc-lite/pull/11619) [`04845b6`](https://github.com/LTplus-AG/ifc-lite/commit/04845b6a6cd04c5bd5ddebf5535647944837defa) Thanks [@louistrue](https://github.com/louistrue)! - `package.json` declares `mcpName: io.github.LTplus-AG/ifc-lite` so the MCP Registry can verify the npm package. `pnpm --filter @ifc-lite/mcp release:manifests` builds the registry `server.json` (schema 2025-12-11) and a Claude Desktop bundle `ifc-lite-<version>.mcpb` from the current version.
- Updated dependencies [[`e3432ad`](https://github.com/LTplus-AG/ifc-lite/commit/e3432ade5063fd9c3d7e5579890b14f64fd8540e), [`6e8b8a0`](https://github.com/LTplus-AG/ifc-lite/commit/6e8b8a0bc0213c76bbc0641862a80413f641039e), [`f9ad478`](https://github.com/LTplus-AG/ifc-lite/commit/f9ad4788b243aec5025e77288592692026261d5c), [`cfbec1d`](https://github.com/LTplus-AG/ifc-lite/commit/cfbec1d35a0e4b8d732b4250e6f75bfe4a5117a7), [`bf3bb2b`](https://github.com/LTplus-AG/ifc-lite/commit/bf3bb2b17a576b74195b6a01dda72f69dcfd7ece), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`2e18fe1`](https://github.com/LTplus-AG/ifc-lite/commit/2e18fe1a48ee4b8833aee757736f5f32f402314d), [`342ea0f`](https://github.com/LTplus-AG/ifc-lite/commit/342ea0f7314e6c193a34220e3b31f33fc2943224), [`b8a0d0f`](https://github.com/LTplus-AG/ifc-lite/commit/b8a0d0f47c152ed38d057d304afef94ddd43c24f), [`a141685`](https://github.com/LTplus-AG/ifc-lite/commit/a141685c39b2a21131d0fcb6a118dede637b64d5), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`85303b7`](https://github.com/LTplus-AG/ifc-lite/commit/85303b7953440b66b43aaa5653aa8dcb0181121a), [`7899ace`](https://github.com/LTplus-AG/ifc-lite/commit/7899ace0390b09956df2c52086d71793d24b1bbe), [`efcdab2`](https://github.com/LTplus-AG/ifc-lite/commit/efcdab2d8927c1e5804ee24fecc45356d66ef72e), [`067f438`](https://github.com/LTplus-AG/ifc-lite/commit/067f43899c99d80373a11d5b61ebfa74cba43595), [`74b0c13`](https://github.com/LTplus-AG/ifc-lite/commit/74b0c13f5ee7c94c991b14c3f649c0a76d28f7a6), [`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9), [`52b0440`](https://github.com/LTplus-AG/ifc-lite/commit/52b0440a96cb8af6b0430456e4770d45e4737c8c), [`99ef479`](https://github.com/LTplus-AG/ifc-lite/commit/99ef479bfd922dd2257357a1b59def1c42c5057c), [`b0e48c5`](https://github.com/LTplus-AG/ifc-lite/commit/b0e48c55aecb80f7680ce78064cb4f01c77635e1), [`88a28fe`](https://github.com/LTplus-AG/ifc-lite/commit/88a28fee98fa5b78f127834e8eda952f70b841a3), [`80cf23b`](https://github.com/LTplus-AG/ifc-lite/commit/80cf23b6d390effcd2abc25ec67d5d71212499c0), [`8465f08`](https://github.com/LTplus-AG/ifc-lite/commit/8465f086e3510e903440dbbf6e17acacbfbacd60), [`96e3cbb`](https://github.com/LTplus-AG/ifc-lite/commit/96e3cbbdc96250426966346a278f75596fcce309), [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41), [`bd51038`](https://github.com/LTplus-AG/ifc-lite/commit/bd5103847a0fa5b2ae928ac4c34ce19a954c9c56), [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f), [`4db4f62`](https://github.com/LTplus-AG/ifc-lite/commit/4db4f6258bc22927a4d51bd4b787c459797859c0), [`fe3af00`](https://github.com/LTplus-AG/ifc-lite/commit/fe3af00f03370c5e979ab68a7f0e256d46776eae), [`0f03408`](https://github.com/LTplus-AG/ifc-lite/commit/0f0340808f474c498d462889a4d5b8874622638b), [`2d8aea8`](https://github.com/LTplus-AG/ifc-lite/commit/2d8aea843a38cc7c9f6e3aeab7926c3e9f92725d), [`4a3cc54`](https://github.com/LTplus-AG/ifc-lite/commit/4a3cc54080f81d1ddd6e291661d4ae503e013f4d), [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a), [`3dfc9d0`](https://github.com/LTplus-AG/ifc-lite/commit/3dfc9d0be7fb8c0c4fdd639afdfbd0d1252af092), [`44a4c34`](https://github.com/LTplus-AG/ifc-lite/commit/44a4c34bb16d90c54cfa4d2fb445e3e02abe9d24), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be), [`19390b0`](https://github.com/LTplus-AG/ifc-lite/commit/19390b0bc5754707cf303bfbfbfe467c6933bcb6), [`1933a79`](https://github.com/LTplus-AG/ifc-lite/commit/1933a79c74a9bc218d39241fdfe8eb719fb9d0d7), [`650d7ab`](https://github.com/LTplus-AG/ifc-lite/commit/650d7abe64d9726670ecbf882332b69f7a02a01f), [`d5f0c37`](https://github.com/LTplus-AG/ifc-lite/commit/d5f0c3780bf12d2f85b6b8c561bd6d35cb73bd0c), [`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9), [`484fcab`](https://github.com/LTplus-AG/ifc-lite/commit/484fcab6ce70466ba0d1a5ddca38fb8485187785), [`907fdea`](https://github.com/LTplus-AG/ifc-lite/commit/907fdea1aac6bef209635d7dee2ba0cb8c283dad), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16), [`b87ec15`](https://github.com/LTplus-AG/ifc-lite/commit/b87ec15fc30de65d3802e2f02ef94a4d21f75839), [`fd6e711`](https://github.com/LTplus-AG/ifc-lite/commit/fd6e711848eb8a1bb73ecacbab23ab796c0cdb90), [`7917990`](https://github.com/LTplus-AG/ifc-lite/commit/79179903377a4fbd30d21ed867660c444f8c4d22), [`b36e49c`](https://github.com/LTplus-AG/ifc-lite/commit/b36e49c3ec69dc6d5fda3be3624fc6e456eb0909), [`a3c9e30`](https://github.com/LTplus-AG/ifc-lite/commit/a3c9e30b544db1fb3958615077b3da550d56a9ce)]:
  - @ifc-lite/a2ui@0.3.0
  - @ifc-lite/bcf@6.0.0
  - @ifc-lite/wasm@14.0.0
  - @ifc-lite/clash@3.1.0
  - @ifc-lite/geometry@9.0.0
  - @ifc-lite/create@6.2.0
  - @ifc-lite/sandbox@4.0.0
  - @ifc-lite/ids-authoring@0.3.8
  - @ifc-lite/mutations@4.2.0
  - @ifc-lite/export@7.0.0
  - @ifc-lite/sdk@11.0.0
  - @ifc-lite/ids@4.0.0
  - @ifc-lite/oci@0.3.0
  - @ifc-lite/parser@11.1.0
  - @ifc-lite/data@7.1.0
  - @ifc-lite/rules@0.8.4
  - @ifc-lite/viewer-core@0.3.0
  - @ifc-lite/flow-nodes@0.12.6
  - @ifc-lite/diff@0.13.5
  - @ifc-lite/cache@3.8.2
  - @ifc-lite/query@2.5.7
  - @ifc-lite/ai@0.2.4

## 0.32.0

### Minor Changes

- [#11344](https://github.com/LTplus-AG/ifc-lite/pull/11344) [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980) Thanks [@louistrue](https://github.com/louistrue)! - Show interactive IFC query, IDS and clash results in MCP Apps hosts with A2UI v1.0. Relay result actions to the connected viewer, support data-bound color legends, and let paired agents deliver A2UI surfaces into a live main viewer tab.

- [#11344](https://github.com/LTplus-AG/ifc-lite/pull/11344) [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980) Thanks [@louistrue](https://github.com/louistrue)! - Send clicks on agent-pushed A2UI surfaces back to the agent. The bridge accepts bounded `ui-event` frames from the paired viewer tab, lists a `viewer_ui_events` tool that drains them (optionally waiting for the next click), and with `--channel` pushes each one into a Claude Code session as a channel message.

### Patch Changes

- Updated dependencies [[`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`f048b75`](https://github.com/LTplus-AG/ifc-lite/commit/f048b753065778f6f6e304d0efcb945005e1bd57), [`0a5bc3b`](https://github.com/LTplus-AG/ifc-lite/commit/0a5bc3b1b60697c789ed9e248bccba5f44cce80c), [`515ba8a`](https://github.com/LTplus-AG/ifc-lite/commit/515ba8a310958d2b934a0eeeaceb93d6e788964d), [`0842da2`](https://github.com/LTplus-AG/ifc-lite/commit/0842da279c4dc942d167647bf6c427a2eb34edaa), [`2ae4a57`](https://github.com/LTplus-AG/ifc-lite/commit/2ae4a57762b360271a295b6be4bd6ecbfbf59104), [`a9483ae`](https://github.com/LTplus-AG/ifc-lite/commit/a9483ae86580d34d0cdc3cc1f67484736a7c1a8a), [`7c5a170`](https://github.com/LTplus-AG/ifc-lite/commit/7c5a170d0fbd392c34726445c306a7f36f96b50e), [`4d5c3c6`](https://github.com/LTplus-AG/ifc-lite/commit/4d5c3c652634dfb32ec4bd32bcf878a26fa6b119), [`c1eeb86`](https://github.com/LTplus-AG/ifc-lite/commit/c1eeb86bbda4adbd17ffb6de6758ef5e90085af9), [`bc0ed4e`](https://github.com/LTplus-AG/ifc-lite/commit/bc0ed4ea86766bd88806f4f1bc448591bde74613), [`690dc7d`](https://github.com/LTplus-AG/ifc-lite/commit/690dc7d0b19bac9104d11402a5ca95f6e2462011), [`d5f096a`](https://github.com/LTplus-AG/ifc-lite/commit/d5f096a1bb97139e68fd9a35a9cc2f8d92c8e165), [`b899ebb`](https://github.com/LTplus-AG/ifc-lite/commit/b899ebbcd2e5d8f4a048bcb129448ba1ecd06c7e), [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`6330892`](https://github.com/LTplus-AG/ifc-lite/commit/6330892f5e5a1e3e92e1868c2951c19ce63b240b), [`f21465f`](https://github.com/LTplus-AG/ifc-lite/commit/f21465fa926def147ec1019be816d4620c9028bc), [`fc89b27`](https://github.com/LTplus-AG/ifc-lite/commit/fc89b27342853551e36dbd4577c7374ff1d251c6), [`f871ca3`](https://github.com/LTplus-AG/ifc-lite/commit/f871ca39f33775921e90647a6fad49f2e8b4f1a6), [`7e86803`](https://github.com/LTplus-AG/ifc-lite/commit/7e86803e82b335f308e101e8d14151de3139fc57), [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6), [`36885cd`](https://github.com/LTplus-AG/ifc-lite/commit/36885cd9d173483553b88a1c5588b165eedc37f9), [`3b7eea5`](https://github.com/LTplus-AG/ifc-lite/commit/3b7eea519cf52430a7ee3b0127297866fbe4ca11), [`a38f750`](https://github.com/LTplus-AG/ifc-lite/commit/a38f7508502f6437d0abe76f0ea49f5858e7525a), [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`5b6ff10`](https://github.com/LTplus-AG/ifc-lite/commit/5b6ff10e17a202e3212a511f6a1285d010ab3b81), [`c7615d0`](https://github.com/LTplus-AG/ifc-lite/commit/c7615d02921fada12dec05c21693b88154d44289), [`356ece7`](https://github.com/LTplus-AG/ifc-lite/commit/356ece76880b114fa7bc3a8f85779c927bea1885), [`0a30e5f`](https://github.com/LTplus-AG/ifc-lite/commit/0a30e5f97446b06068b9f80fbff7bc4484e0d708)]:
  - @ifc-lite/a2ui@0.2.0
  - @ifc-lite/bcf@5.2.3
  - @ifc-lite/export@6.0.0
  - @ifc-lite/wasm@13.1.0
  - @ifc-lite/cache@3.8.1
  - @ifc-lite/geometry@8.4.0
  - @ifc-lite/ids@3.5.2
  - @ifc-lite/viewer-core@0.2.31
  - @ifc-lite/parser@11.0.1
  - @ifc-lite/sdk@10.2.0
  - @ifc-lite/flow@0.9.0
  - @ifc-lite/ai@0.2.3
  - @ifc-lite/create@6.1.1
  - @ifc-lite/flow-nodes@0.12.5
  - @ifc-lite/diff@0.13.4
  - @ifc-lite/ids-authoring@0.3.7
  - @ifc-lite/rules@0.8.3

## 0.31.0

### Minor Changes

- [#10596](https://github.com/LTplus-AG/ifc-lite/pull/10596) [`e7109e7`](https://github.com/LTplus-AG/ifc-lite/commit/e7109e7c927c738b2d7dbd63a18692c8beaf612e) Thanks [@louistrue](https://github.com/louistrue)! - The `--bridge` protocol now carries image results. A tab may send MCP `image` content (PNG, JPEG or WebP, checked against its file signature, at most 2 per result and 3 MiB of base64 each), and the bridge forwards it to the agent unchanged. The bridge advertises this with `features: ["image-content"]` in `welcome`; the protocol version stays 1, and a tab paired with an older bridge sends a text note asking for an update instead. `BridgeCallResult.content` is now `BridgeContent[]` (text or image), so TypeScript code reading `.text` from a block must narrow on `type` first.
  
  The TypeScript change is breaking and uses the repository's minor bump policy for 0.x packages.
  
  The viewer adds a read-only `viewer_screenshot` agent tool: the current viewport through the same native capture as the toolbar screenshot, scaled to `max_width` (256 to 1920, default 1024) and returned as JPEG or PNG.

- [#10537](https://github.com/LTplus-AG/ifc-lite/pull/10537) [`0ae24d5`](https://github.com/LTplus-AG/ifc-lite/commit/0ae24d5d962c5604ea957942a21b64a956aab4bf) Thanks [@louistrue](https://github.com/louistrue)! - The georeferencing doctor: check and fix a model's georeferencing from the CLI, MCP and SDK.
  
  - SDK: `bim.georef.check({ allowNetwork? })` diagnoses with `@ifc-lite/georef-check`, using `@ifc-lite/data`'s EPSG catalogue and `@ifc-lite/geo` transformers resolved for the CRSs the diagnosis needs (names through `@ifc-lite/geo` first, then the catalogue). Offline by default; checks a missing capability prevented are listed in `skipped` with what would enable them. `bim.georef.planFixes(report, { choose?, values?, acceptApproximateDatum? })` gives every suggested fix a status (`ready`, `needs-value`, `review`, `manual`, `alternative`, `conflict`); `bim.georef.fix(plan)` applies only the `ready` ones, never a fix the checker marks uncertain. `bim.georef.setSite({ RefLatitude, RefLongitude, RefElevation })` writes IfcSite's position (IfcCompoundPlaneAngleMeasure to the millionth of a second), as one undo step; the doctor derives it from the map conversion only when that is plausible and the datum shift is not an approximation the user has not accepted.
  - CLI: `ifc-lite georef check <file>` (human or `--json`; exit 1 on findings at or above `--fail-on`, default `error`; `--allow-network`) and `ifc-lite georef fix <file> --out F` (= `check --fix`; `--apply ID`, `--value PATH=V`, `--dry-run`, `--accept-approximate-datum`), which shows each change, writes a new file, verifies it reads back and checks it again.
  - MCP: `georeferencing_check` (report and plan as JSON) and `georeferencing_fix`; `georeferencing_write` gains action `site`.
  - georef-check: site latitude/longitude fixes are `apply.via: 'georef.site'`.
  
  The doctor refuses input/output aliases and verifies site fields before saving. Invalid user values stay unresolved; derived site values wait for a recheck if their conversion changes. Site writes retain ownership of their positional edits, and session reads match the exported first-valid-site selection.

- [#10382](https://github.com/LTplus-AG/ifc-lite/pull/10382) [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b) Thanks [@louistrue](https://github.com/louistrue)! - Read and write georeferencing from the SDK, the CLI and the MCP server.
  
  - SDK: `bim.georef.get/set/update/remove` on headless contexts, plus `readGeoreferencing(store)`. Each write is one undo step: `mutation_undo` takes a whole write back, never part of one, and `get()` reports what the export contains, or says it cannot: when a generic edit (a positional attribute, a re-pointed `MapUnit` or conversion reference, an edited unit record, a retyped or second conversion record created through the store API) changes something the state is read from that `get()` does not interpret, `get().untrusted` lists why, a same-name unit is not carried, `update` refuses with `UNSUPPORTED_RECORD`, and a record created through the generic API blocks `set`/`update`/`remove` until it is deleted. IFC4/IFC4X3 write `IfcProjectedCRS` + `IfcMapConversion` (IFC4X3 with FactorX/Y/Z: `IfcMapConversionScaled`) through the exporter's existing georeferencing writer; IFC2X3 writes the `ePSet_MapConversion` / `ePSet_ProjectedCRS` property sets. Writes fail closed with a `GeoreferencingError` naming the missing input: no CRS, map unit, scale or factor is guessed, a model without a representation context (IFC2X3: IfcSite) is refused, an existing georeferencing is replaced only with `replace: true`, contradicting values are refused, and unknown keys are refused by `set` and `update` alike. A map unit is carried from an existing same-named CRS only when the reader resolved it. FactorX/Y/Z are accepted only for FILE_SCHEMA `IFC4X3` / `IFC4X3_ADD2` (not the IFC4X3 release candidates). `bim.export.ifc` throws when the exporter could write the session's georeferencing only in part. On IFC2X3, `Description` is written as IfcText and a CRS rename carries `ePSet_MapConversion.TargetCRS` along.
  - CLI: `ifc-lite georef show|set|update|remove`; `info` reports the model's georeferencing.
  - MCP: `georeferencing_write`; `georeferencing` now also returns the SDK shape as `georef`, including unsaved session writes.
  - Export: `StepExporter` writes `IfcMapConversionScaled` when all three factors are requested and the output FILE_SCHEMA declares it (`IFC4X3` / `IFC4X3_ADD2`; otherwise a plain `IfcMapConversion` and a warning), and edits FactorX/Y/Z on an existing scaled conversion (Rust mutation-log writer in parity). New: `isExpressibleMapUnit`, `declaresMapConversionScaled`, and `stats.georeferencingWarnings` (the warnings of the georeferencing phase).
  - Parser: the on-demand georeferencing reader now resolves a conversion-based MapUnit through its IfcMeasureWithUnit, so `US SURVEY FOOT` (as ifc-lite itself writes it) no longer reads back as METRE. `ProjectedCRS.mapUnitResolved` (new, optional) says whether `mapUnit` was read or is the METRE default for a unit the reader could not resolve, and an `IfcConversionBasedUnitWithOffset` MapUnit with a zero offset now resolves like its supertype (the Rust reader too).
  - Export: a georeferencing request that carries no plan (the viewer's own edits) and is incomplete (a new `IfcProjectedCRS` with no position, or a position missing Eastings, Northings or OrthogonalHeight) is refused with an error, in the TypeScript and the Rust writer. The viewer shows it as an export failure. A planned request (SDK, CLI, MCP) keeps the warning.
  
  Compatibility: the export package takes a major bump because incomplete new map-conversion requests now fail instead of fabricating zero coordinates. Callers creating a conversion must provide Eastings, Northings and OrthogonalHeight. The parser takes a conservative major bump because resolving FOOT, US SURVEY FOOT, zero-offset conversion-based units and their declared measure scale corrects the existing IFC unit-reading contract but changes returned unit/scale values for previously misread files; no exported name or input shape is removed. Callers must use the returned unit and scale rather than rely on the former incorrect METRE fallback for resolvable units.
  
  WASM compatibility: the public `exportStep` binding now throws when an unplanned new georeferencing request lacks a complete position, matching the TypeScript exporter refusal instead of returning bytes with fabricated zero coordinates. The WASM package therefore also takes a major bump.

- [#11053](https://github.com/LTplus-AG/ifc-lite/pull/11053) [`0dc2c3a`](https://github.com/LTplus-AG/ifc-lite/commit/0dc2c3a52bf09c7f83ff04af9135a7032ba6ed29) Thanks [@louistrue](https://github.com/louistrue)! - Negotiate optional acknowledgements for intact viewer operation replies. Compatible peers confirm when a pending call accepts a reply, so the viewer can release candidates from discarded results.

### Patch Changes

- [#10860](https://github.com/LTplus-AG/ifc-lite/pull/10860) [`054569a`](https://github.com/LTplus-AG/ifc-lite/commit/054569a4f3719b4bff505a45d1cbed4eb6520192) Thanks [@louistrue](https://github.com/louistrue)! - A `DELETE_PROPERTY` mutation records the deleted row's `valueType` and `dataType`, so undoing the delete restores the property with its type, not as text, in the viewer and in the MCP server's undo. In a collab room, undo and redo now reach peers in the cases they missed: an edit to an unset attribute (inspector, reviewed changes, `bim.mutate.setAttribute`) and a move. Redoing an edit that cleared an attribute clears it again instead of writing the text `null`.
- Updated dependencies [[`3b2e398`](https://github.com/LTplus-AG/ifc-lite/commit/3b2e3985a97d3d21b44337a33cc8fe7aef477c91), [`cf65b36`](https://github.com/LTplus-AG/ifc-lite/commit/cf65b3686136786a72b3bfabf0f1222ab211e675), [`327a733`](https://github.com/LTplus-AG/ifc-lite/commit/327a733e8acd386c5b2252cc605117175f9c8c20), [`73a0edd`](https://github.com/LTplus-AG/ifc-lite/commit/73a0eddfae97a8376a7cb706010b43479c99be0e), [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef), [`b95d529`](https://github.com/LTplus-AG/ifc-lite/commit/b95d529e4fe1fcc2cf25dd75809ef79bd57b7d20), [`eceb4ca`](https://github.com/LTplus-AG/ifc-lite/commit/eceb4ca09d73900802ca045dc695acbd133cd90e), [`054569a`](https://github.com/LTplus-AG/ifc-lite/commit/054569a4f3719b4bff505a45d1cbed4eb6520192), [`1a933af`](https://github.com/LTplus-AG/ifc-lite/commit/1a933af1c00a82b706a180f4b23e3e083e5b0514), [`ef4d13e`](https://github.com/LTplus-AG/ifc-lite/commit/ef4d13e83c98b0a19c0be44e96973705151099e1), [`1d6fccf`](https://github.com/LTplus-AG/ifc-lite/commit/1d6fccf36771a30dfee6d67ac04a320accc47b7e), [`0eab51c`](https://github.com/LTplus-AG/ifc-lite/commit/0eab51ce15ae5bfed2520b890e63d7e16298108c), [`c4b9047`](https://github.com/LTplus-AG/ifc-lite/commit/c4b9047de2125c5d6010719f2c05676440220ab7), [`1c90760`](https://github.com/LTplus-AG/ifc-lite/commit/1c9076074d07eea0811a713d227f3839a4fe9756), [`d4c8cf4`](https://github.com/LTplus-AG/ifc-lite/commit/d4c8cf47a8734084f69e661ac1aa1c33f1908adb), [`0ae24d5`](https://github.com/LTplus-AG/ifc-lite/commit/0ae24d5d962c5604ea957942a21b64a956aab4bf), [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`7053690`](https://github.com/LTplus-AG/ifc-lite/commit/7053690af8cd5e2c0c6853a8a9e7215fe4f69db3), [`cedc6c4`](https://github.com/LTplus-AG/ifc-lite/commit/cedc6c4e595d2065aaf96a1133dd4b211c309b97), [`38ef050`](https://github.com/LTplus-AG/ifc-lite/commit/38ef050d9585a468132f11c4ec822ceaf157d6b2), [`f3e347e`](https://github.com/LTplus-AG/ifc-lite/commit/f3e347ead2176f7120d5a2e0ffc572c141bfa7ad), [`5669c62`](https://github.com/LTplus-AG/ifc-lite/commit/5669c625b64fb2b9c5f58f006e9197ff4e363c1d), [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5), [`073de01`](https://github.com/LTplus-AG/ifc-lite/commit/073de014d989c750e5930b205cc35d87d8570a0c), [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5), [`d17f7cc`](https://github.com/LTplus-AG/ifc-lite/commit/d17f7cc862444e00c5bd6e9e060a19e32200e57e), [`089bcb5`](https://github.com/LTplus-AG/ifc-lite/commit/089bcb526e1ed474058ee7c75fa8abfffd13e2a6), [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44), [`25de928`](https://github.com/LTplus-AG/ifc-lite/commit/25de928d55302ac75b40d2d241a13e819b0aea51), [`57b3409`](https://github.com/LTplus-AG/ifc-lite/commit/57b34097c81a8819715065bfaef71078d3478806), [`90889b7`](https://github.com/LTplus-AG/ifc-lite/commit/90889b75e6e7063c2a120ee1eacdcb9a5aa863cd), [`fe05a51`](https://github.com/LTplus-AG/ifc-lite/commit/fe05a5174d8bb63e87dddbe7e68295eb8d1bd035), [`4e1436b`](https://github.com/LTplus-AG/ifc-lite/commit/4e1436bb25b66d68cd63916a4c6211f82b65c61b), [`c535b22`](https://github.com/LTplus-AG/ifc-lite/commit/c535b221a0c0ed237e7ec83637df5fb308c0138b), [`ab86fcb`](https://github.com/LTplus-AG/ifc-lite/commit/ab86fcbcc5ec3bf9b6b86137684bc7dd1a3b89be), [`2088a50`](https://github.com/LTplus-AG/ifc-lite/commit/2088a50fbd535bf22d580ad3a8e05a13204cd967), [`0cf8a22`](https://github.com/LTplus-AG/ifc-lite/commit/0cf8a229c97224f4fde2afea554cd46ce1afcd81), [`4ae69dc`](https://github.com/LTplus-AG/ifc-lite/commit/4ae69dce625587b3b87826cb32247acd4408ebf8), [`a1c2588`](https://github.com/LTplus-AG/ifc-lite/commit/a1c25887acfaba313db68b556059c357c72283e1), [`b888736`](https://github.com/LTplus-AG/ifc-lite/commit/b8887367aaa740c5e0584138d4273ce98ca5d9a5), [`60f75bf`](https://github.com/LTplus-AG/ifc-lite/commit/60f75bf1f8418cf4f1598c8cc570de55209ee268), [`70568d4`](https://github.com/LTplus-AG/ifc-lite/commit/70568d4e0ea03c785bc0ed7d3338f354a361b347), [`97de03a`](https://github.com/LTplus-AG/ifc-lite/commit/97de03ad7c9a2ed240e744aee19d9b911338466b), [`6c2ece6`](https://github.com/LTplus-AG/ifc-lite/commit/6c2ece6857c330cc37b44386181c2a2022df1864), [`b0639bb`](https://github.com/LTplus-AG/ifc-lite/commit/b0639bba6b01401b222f70bbec54f006a732ab4e), [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c), [`1264e71`](https://github.com/LTplus-AG/ifc-lite/commit/1264e71f714ef36e347b658b897e09a22294b3d2), [`79a3e8c`](https://github.com/LTplus-AG/ifc-lite/commit/79a3e8cd0a3998cbb674b7f25457f20f3b355fb8), [`d96b53a`](https://github.com/LTplus-AG/ifc-lite/commit/d96b53a32480683d51c6137f586385e123c93421), [`306b41c`](https://github.com/LTplus-AG/ifc-lite/commit/306b41cb17c43557c416b1d498a68de727fe125c), [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e), [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef), [`e0637f1`](https://github.com/LTplus-AG/ifc-lite/commit/e0637f1d90f1ae8432ca413e386c203449eacb74), [`dcd0ae7`](https://github.com/LTplus-AG/ifc-lite/commit/dcd0ae7a56f177735abe0075a24aa8a246b02974), [`ca88662`](https://github.com/LTplus-AG/ifc-lite/commit/ca886626e182f59d518a3f6a64798ef88041ebca), [`d706d3b`](https://github.com/LTplus-AG/ifc-lite/commit/d706d3b345155c06028a372bc27533fe7e492267)]:
  - @ifc-lite/export@5.0.0
  - @ifc-lite/bcf@5.2.2
  - @ifc-lite/wasm@13.0.0
  - @ifc-lite/geometry@8.3.0
  - @ifc-lite/clash@3.0.1
  - @ifc-lite/mutations@4.1.0
  - @ifc-lite/create@6.1.0
  - @ifc-lite/sdk@10.1.0
  - @ifc-lite/parser@11.0.0
  - @ifc-lite/ifcx@4.7.1
  - @ifc-lite/ai@0.2.2
  - @ifc-lite/flow-nodes@0.12.4
  - @ifc-lite/diff@0.13.3
  - @ifc-lite/viewer-core@0.2.30
  - @ifc-lite/rules@0.8.2
  - @ifc-lite/ids@3.5.1
  - @ifc-lite/ids-authoring@0.3.6
  - @ifc-lite/query@2.5.6

## 0.30.0

### Minor Changes

- [#9409](https://github.com/LTplus-AG/ifc-lite/pull/9409) [`449a837`](https://github.com/LTplus-AG/ifc-lite/commit/449a837b9846c5a978493d6f6297955f59607236) Thanks [@louistrue](https://github.com/louistrue)! - Add planar mirror with hosted cuts and door handedness, classification creation and assignment, SDK store methods, and MCP tools.

- [#9537](https://github.com/LTplus-AG/ifc-lite/pull/9537) [`0121719`](https://github.com/LTplus-AG/ifc-lite/commit/0121719da77ba42a813fbda4e1bf9f4ec281564c) Thanks [@louistrue](https://github.com/louistrue)! - Ignore initialized notifications until an initialize request has succeeded.

- [#9905](https://github.com/LTplus-AG/ifc-lite/pull/9905) [`dc3f936`](https://github.com/LTplus-AG/ifc-lite/commit/dc3f936c51cd990838399df9557fe1b20e6c5833) Thanks [@louistrue](https://github.com/louistrue)! - Add `ifc-lite-mcp --bridge`: a stdio MCP server that forwards tool calls over a loopback WebSocket (`127.0.0.1`, default port 21517, `--bridge-port` to change) to one paired ifc-lite browser tab, so a local agent can work on the model open there. It loads no model of its own and stops, freeing its port, when stdin ends, closes or errors, or on SIGINT/SIGTERM, answering pending calls first.
  
  - Pairing uses a one-time code shown by the new always-listed `bridge_status` tool and on stderr, with the port and code in the link's URL fragment. Wrong codes never retire the code. After one, every code comparison is deferred by a growing delay (250 ms up to 5 s), and a deferred attempt keeps its slot, so guessing is held to at most 4 comparisons per delay (0.8 per second at the cap). A local process, or a page on an allowed origin, can still block pairing (never pair) while it keeps attacking; allow only origins whose content you trust. The bridge says so on stderr, and `bridge_status` reports `pairingPressure`. The hello must arrive within 3 s.
  - The upgrade is refused unless the Origin is allowlisted: the `--bridge-viewer-url` origin (default `https://ifclite.com`; a configured URL replaces the default, so add `--allow-origin https://ifclite.com` to keep it) plus each `--allow-origin`, and the Host is loopback. Plain `http:` origins are accepted only on loopback hosts unless `--insecure` is passed.
  - Each tab tool carries a `readOnly` label. While the tab grants read-only access, or the bridge runs `--read-only`, tools the tab labels mutating are hidden and refused. The labels are the tab's claim, and the tab must enforce read-only itself. Tools are listed with MCP `annotations` (`readOnlyHint`, `destructiveHint`) and an optional `title`.
  - Tab-supplied frames are bounded as a whole before any field is read. Descriptors, schemas and results are bounded in size and depth, and an unpaired connection may send at most 1.25 MiB (`BRIDGE_LIMITS`). Diagnostic strings derived from tab input (error messages, log lines, error paths, client name and version) are clipped and stripped of control characters. Tool names, titles, descriptions and schemas are bounded by the documented limits. Tool results pass through as text, unaltered, within the result limits (4 MiB, depth, value count), and the agent is told to treat them as data. Frame handlers run under a guard, so a frame cannot crash the process. Outbound calls are bounded too: at most 4 MiB per call, 64 waiting per session, and 32 MiB queued on the socket. Non-finite arguments are refused. Results may carry text and structured content only, and the agent is told that tab-supplied text is data, not instructions.
  - The transport-neutral frame protocol is exported, browser-safe, as `@ifc-lite/mcp/bridge-protocol`.
  
  Also:
  
  - `MCPServer` takes an optional `instructions` string.
  - `Tool` and `ToolDefinition` take optional `title` and `annotations` (new `ToolAnnotations` type).
  - `ToolErrorCode` gains `VIEWER_NOT_CONNECTED` and `TIMEOUT`.
  - Input validation now reads only own properties, so a schema property named `toString` or `constructor` is no longer confused with `Object.prototype`.
  - Over stdio, a response that cannot be serialized now answers its request with a JSON-RPC error instead of being dropped.
  
  The browser side ships separately.

- [#10116](https://github.com/LTplus-AG/ifc-lite/pull/10116) [`ecaaed7`](https://github.com/LTplus-AG/ifc-lite/commit/ecaaed785ff78e3ee65ea6640dd0538032560714) Thanks [@louistrue](https://github.com/louistrue)! - Expose storey-add planning, top constraints and copy-to-storeys through MCP and CLI, with canonical plan details, persisted constraints and per-floor copy notices.

- [#9537](https://github.com/LTplus-AG/ifc-lite/pull/9537) [`0121719`](https://github.com/LTplus-AG/ifc-lite/commit/0121719da77ba42a813fbda4e1bf9f4ec281564c) Thanks [@louistrue](https://github.com/louistrue)! - Order requests only until the initialize response is written; keep later requests concurrent, preserve cancellation before dispatch, and detach immediately at stdin EOF.

- [#9482](https://github.com/LTplus-AG/ifc-lite/pull/9482) [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b) Thanks [@louistrue](https://github.com/louistrue)! - Export Rhino .3dm from the CLI (`--format 3dm`) and MCP (`export_3dm`). The scene builder ships as the separate `@ifc-lite/wasm/rhino` payload, loaded by `@ifc-lite/geometry`'s `exportRhinoScene` on first use, so the default engine wasm does not grow.

- [#9038](https://github.com/LTplus-AG/ifc-lite/pull/9038) [`be383fb`](https://github.com/LTplus-AG/ifc-lite/commit/be383fb9d2a91abfc90882dcafdff24ab63179a0) Thanks [@louistrue](https://github.com/louistrue)! - Storey tools ([#9013](https://github.com/LTplus-AG/ifc-lite/issues/9013)): `storey_list`, `storey_add`, `storey_rename`, `storey_plan_edit`, `storey_edit` and `storey_delete` add, re-level and delete storeys in a loaded model through `bim.store`, the same path as the viewer's storey manager. `storey_plan_edit` dry-runs an edit and reports refusals before anything is written. Each write is one `mutation_undo` batch.

- [#10109](https://github.com/LTplus-AG/ifc-lite/pull/10109) [`3bb5451`](https://github.com/LTplus-AG/ifc-lite/commit/3bb54514c08fa4ee95414687f56ca946c7366a57) Thanks [@louistrue](https://github.com/louistrue)! - Accept slab opening Position, Width and Depth parameters in place_opening through the existing hosted-opening SDK API. Preserve wall, door and window placement.

- [#9430](https://github.com/LTplus-AG/ifc-lite/pull/9430) [`d136dfb`](https://github.com/LTplus-AG/ifc-lite/commit/d136dfb006619f6c5ad0d0a04abef6bfba66e7ec) Thanks [@louistrue](https://github.com/louistrue)! - Include model-qualified matched objects in rule coverage so object quality gates count federated models without conflating equal GlobalIds.
  
  Keep clash findings for distinct objects whose exporter repeated a GlobalId, while preserving self-pair suppression for geometry parts sharing the same source object reference.
  
  Breaking change: clash IDs involving repeated GlobalIds now include entity references to distinguish those objects. Comparisons against runs saved with the previous IDs may report resolved and added findings; establish a new baseline after upgrading. Ordinary identifiers retain their previous IDs; reserved-prefix and whitespace-containing keys, model IDs and rule IDs are escaped to prevent collisions.
  
  Tag and escape ambiguous identities so literal keys cannot collide with reference-qualified keys. Repeated-key endpoints carry `keyAmbiguous`; review decisions and element-pair exclusions distinguish their entity references, and portable analysis runs preserve and validate that marker. Decisions for ambiguous objects require renewal if their references are renumbered. `clashElementIdentity` exposes the same decision key to integrations.
  
  The SDK review adapter uses these keys for finding lineages and revision comparison. SDK consumers must also establish a new clash baseline after upgrading; the SDK release is major for this behavior change.
  
  CLI JSON, MCP clash rows, and sandbox `bim.clash` results also expose the changed IDs. Their releases carry the same compatibility migration (major for sandbox; minor for the pre-1.0 CLI and MCP packages). Re-establish baselines and stored ID-based references after upgrading these integrations.
  
  The viewer also declares a major release: saved element-pair exclusions whose keys require escaping (reserved prefix or whitespace) must be renewed using the new identity encoding. Existing repeated-key exclusions likewise require renewed review to avoid transferring decisions between distinct objects.

### Patch Changes

- [#9406](https://github.com/LTplus-AG/ifc-lite/pull/9406) [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b) Thanks [@louistrue](https://github.com/louistrue)! - Join coincident wall-chain endpoints automatically, carry grid-bound products when their grid moves, and enable native edge alignment in the headless CLI.
  
  Keep implicit wall joins best-effort: refused joins leave the wall added and report notices on the returned SDK entity reference. Explicit joins still refuse atomically.
  
  Share finite schema-name snapshots while indexing wall endpoints and reading a wall, and reuse the creation anchor for implicit joins to reduce cold overhead when no walls join.
  
  Discover implicit wall joins through a session endpoint index rather than rereading every wall for each addition. Commit index additions with their owning SDK/viewer transaction and invalidate on other model edits.
  
  When sliding a joined wall, extend or trim neighbours on their existing axes instead of rotating them. Recompute end cuts against the moved face; refuse parallel, non-finite, collapsed or reversed intersections atomically with an explanatory error. Rotations retain their existing corner carry.
  
  Maintain wall endpoints during public raw creation so the first ordinary wall addition does not rescan a raw-authored session. Incomplete geometry and intervening edits invalidate the cache.

- [#9407](https://github.com/LTplus-AG/ifc-lite/pull/9407) [`63a0246`](https://github.com/LTplus-AG/ifc-lite/commit/63a0246ffaebf32c0a5f26a158f0214a87c3b5bc) Thanks [@louistrue](https://github.com/louistrue)! - Copies never drop or silently mis-attach an element ([#9352](https://github.com/LTplus-AG/ifc-lite/issues/9352)). `bim.store.copyElements`, `arrayElements` and `copyToStoreys` return one ref per selected element per transform: a door selected with its wall used to be copied with the wall but left out of the result, so a copied floor came back one element short. New `copiesOfSelection` maps a selection to its copies. A copy whose top cannot follow its new storey is listed in its ref's `unattachedTops` (also in `copyToStoreysInStore`'s per-storey result, the MCP copy tools and a viewer toast); a copy whose placement cannot be read is now cleared and listed instead of staying attached at the wrong height. `copyProductInStore` writes the copy and its attachment re-bind atomically. `auto` attaches a level beam whose top face meets the storey above. The viewer's `bim.store.addCurtainWall` and `addColumnOnGrid` apply `TopConstraint` as headless does.

- [#9883](https://github.com/LTplus-AG/ifc-lite/pull/9883) [`942d565`](https://github.com/LTplus-AG/ifc-lite/commit/942d56555fdaf0c0572708516f202df76a0fb6b2) Thanks [@louistrue](https://github.com/louistrue)! - Rhino .3dm export stamps the layers that stand for the project and the spatial structure (site, building, storey) with `IFC::GlobalId` and `IFC::Class` layer user text, and storeys with `IFC::Elevation` in metres, so a reader can rebuild the IFC spatial tree from the layer table. `RhinoLayer` in the scene manifest gains a required `userStrings` field, which `writeRhino3dm` writes with `Layer.setUserString`.

- [#9121](https://github.com/LTplus-AG/ifc-lite/pull/9121) [`baf4bdd`](https://github.com/LTplus-AG/ifc-lite/commit/baf4bdd632727134c1b694bdee8f9e8d2e3b0d2f) Thanks [@louistrue](https://github.com/louistrue)! - Storey authoring from the CLI and scripts ([#9025](https://github.com/LTplus-AG/ifc-lite/issues/9025), follow-up to [#9013](https://github.com/LTplus-AG/ifc-lite/issues/9013)). `ifc-lite storey <file> list|add|rename|edit|delete` lists storeys, adds them with the neighbours' naming and spacing, re-levels them (`--elevation` or `--floor-height`), and deletes them (`--move-to` or `--delete-contents`), with `--dry-run` and `--json`. It runs the same `bim.store` path as the viewer and MCP, so geometry follows storeys and every refusal is reported before anything is written. `bim.store.suggestStorey` exposes the neighbour-based defaults, and MCP `storey_add` now uses it. Scripts in the viewer's sandbox get the storey methods, typed in the generated `bim` globals, and the assistant's store method list includes them.
- Updated dependencies [[`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`53c9f6c`](https://github.com/LTplus-AG/ifc-lite/commit/53c9f6c7a7e2a163a4ba64278a2cb9701d3a33b2), [`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c), [`6cc7178`](https://github.com/LTplus-AG/ifc-lite/commit/6cc717869ad47c6fe540544a2ac3d5fb85fca8c0), [`449a837`](https://github.com/LTplus-AG/ifc-lite/commit/449a837b9846c5a978493d6f6297955f59607236), [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b), [`c9dba2f`](https://github.com/LTplus-AG/ifc-lite/commit/c9dba2ff4c2dd4bae8fd8651d50c0f56870b3395), [`b1a6ba7`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6ba7be976b9eb47e9a5587a1016e931fc170b), [`dee6005`](https://github.com/LTplus-AG/ifc-lite/commit/dee60058bb0c8d864c06c3a641afba72acced3a6), [`46f0026`](https://github.com/LTplus-AG/ifc-lite/commit/46f0026937c3f3274ed3e4954ea9feac3b5c3ee2), [`3a8747b`](https://github.com/LTplus-AG/ifc-lite/commit/3a8747b6f6fa9eeef5941c27acae0024cc700b40), [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d), [`aca42e7`](https://github.com/LTplus-AG/ifc-lite/commit/aca42e7780691e2b6325e77ada6736233a739b1e), [`d0be5a6`](https://github.com/LTplus-AG/ifc-lite/commit/d0be5a6e959e9c8714793ef4e1e5d0c3b6156247), [`440bcfe`](https://github.com/LTplus-AG/ifc-lite/commit/440bcfee4ed9136b94536863641fd639d1bb762a), [`94ca2db`](https://github.com/LTplus-AG/ifc-lite/commit/94ca2db4d6a13771a837cc9d342729ca9cfaefc6), [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`63a0246`](https://github.com/LTplus-AG/ifc-lite/commit/63a0246ffaebf32c0a5f26a158f0214a87c3b5bc), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`34ea288`](https://github.com/LTplus-AG/ifc-lite/commit/34ea288d47295a7f03dbbc7008a618c9826f73fc), [`6f123aa`](https://github.com/LTplus-AG/ifc-lite/commit/6f123aa059aaf1552f578f0ecabcf108e82a21e2), [`d1c04bb`](https://github.com/LTplus-AG/ifc-lite/commit/d1c04bb65dec24294dacf04f5dbd21dc10c6d64b), [`b792acf`](https://github.com/LTplus-AG/ifc-lite/commit/b792acf540770dad934bc7c96a205428d959f445), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`036a655`](https://github.com/LTplus-AG/ifc-lite/commit/036a655955bfde75720b4fc23e6f667240162d9e), [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32), [`25d868a`](https://github.com/LTplus-AG/ifc-lite/commit/25d868a507f3d582fcfbdab2bf879a3025bbfd26), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`e33f11b`](https://github.com/LTplus-AG/ifc-lite/commit/e33f11b6dc49f869f016ee2fb31215772ae2eef9), [`b085c65`](https://github.com/LTplus-AG/ifc-lite/commit/b085c65b50c4355e5d0db202f4f486f5703b48c9), [`a3f3704`](https://github.com/LTplus-AG/ifc-lite/commit/a3f37041083ce2441d5bc38bdf55b6baaf22c84f), [`9a9b5b0`](https://github.com/LTplus-AG/ifc-lite/commit/9a9b5b035326bd70c0421588bf4a9a5db8d47323), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`41a22de`](https://github.com/LTplus-AG/ifc-lite/commit/41a22de54b9e0a44340b7de08cfe878511bc7acd), [`7449ade`](https://github.com/LTplus-AG/ifc-lite/commit/7449ade0e8ea5f9d336bb173df4fb68281348ce0), [`74c9c09`](https://github.com/LTplus-AG/ifc-lite/commit/74c9c09a7f98abb8fdc87755d26e2c469d04781a), [`7a98150`](https://github.com/LTplus-AG/ifc-lite/commit/7a98150d8512c300595606bfaad2c71fe17cad56), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`28d08de`](https://github.com/LTplus-AG/ifc-lite/commit/28d08de68add73c94d99f57879cd3e1f0c2827b3), [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3), [`575b0c3`](https://github.com/LTplus-AG/ifc-lite/commit/575b0c34f4175b257d21ec69beae02fd0a7e610a), [`428b14c`](https://github.com/LTplus-AG/ifc-lite/commit/428b14cbc58781b065e647076bc420f2c0ed8b27), [`42254b8`](https://github.com/LTplus-AG/ifc-lite/commit/42254b8676dda36be70b678924744b97f91c9ee8), [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73), [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`dfe517f`](https://github.com/LTplus-AG/ifc-lite/commit/dfe517f05880005f4865f784c5b9b38feebf0705), [`fc03027`](https://github.com/LTplus-AG/ifc-lite/commit/fc0302759de14482ad4cfa1a4c6d68666d296b49), [`23c730d`](https://github.com/LTplus-AG/ifc-lite/commit/23c730d90bc545dc9c5bfe083bceaf63d56eafe7), [`d23dc72`](https://github.com/LTplus-AG/ifc-lite/commit/d23dc7247717cda9a2cd357ab052a7fa742d3ddd), [`e53841c`](https://github.com/LTplus-AG/ifc-lite/commit/e53841cc077c8567f3869a508459817c04ffbce7), [`23f2f05`](https://github.com/LTplus-AG/ifc-lite/commit/23f2f0562aa2c60d7114769b39431d73d5661f02), [`055ca50`](https://github.com/LTplus-AG/ifc-lite/commit/055ca50e382e00b6fdda6e82ad13b70b85692fc0), [`d9bf99e`](https://github.com/LTplus-AG/ifc-lite/commit/d9bf99efb34c77cf9f2dab2c1d42d91dc62f1a85), [`41b84b0`](https://github.com/LTplus-AG/ifc-lite/commit/41b84b0e834b0fe52b5fa9f85ec739e20270f50a), [`07c3fd7`](https://github.com/LTplus-AG/ifc-lite/commit/07c3fd73b4b46e144ba477109e442d4686e090c4), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`22777ff`](https://github.com/LTplus-AG/ifc-lite/commit/22777ff1da1b15770b42f890d0e1abb587e5a62d), [`5558939`](https://github.com/LTplus-AG/ifc-lite/commit/55589392fb1f67b89f79283996668eebcb867bb3), [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca), [`3b677d4`](https://github.com/LTplus-AG/ifc-lite/commit/3b677d4613b21c0d5ca2d07c5e5dd96c24a176bb), [`d3ae509`](https://github.com/LTplus-AG/ifc-lite/commit/d3ae509dee0051a686a6ec216c18c68d3e8659fa), [`6ec3730`](https://github.com/LTplus-AG/ifc-lite/commit/6ec373081daff0b0455a596e0c3d49c6058bb331), [`ee3786b`](https://github.com/LTplus-AG/ifc-lite/commit/ee3786b45a038e2ad727879eb47bb13aad1022b2), [`6e880d7`](https://github.com/LTplus-AG/ifc-lite/commit/6e880d75bc21f085b054e0fc940140517ddb7da3), [`5b881f3`](https://github.com/LTplus-AG/ifc-lite/commit/5b881f35e0dee96e34aaa6a47c260c90d4c29b31), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`cc09e65`](https://github.com/LTplus-AG/ifc-lite/commit/cc09e65d6c747b100bc48239f22ebe14c3327b00), [`f6d9905`](https://github.com/LTplus-AG/ifc-lite/commit/f6d9905e0b7b1f94ae467e57c3b9b53b8baf3637), [`a1a7d46`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7d46abf4b1c795c735a8d211503ae0f0c6486), [`6b14db9`](https://github.com/LTplus-AG/ifc-lite/commit/6b14db99d3404cc12088f629bda6c4e6e1b5df6a), [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0), [`cde9160`](https://github.com/LTplus-AG/ifc-lite/commit/cde9160046c5c91437d4865c70a51b64fda5f12b), [`5a505d8`](https://github.com/LTplus-AG/ifc-lite/commit/5a505d8580cff60b8eddc7b7f3975bf66c80283e), [`9a8ef4c`](https://github.com/LTplus-AG/ifc-lite/commit/9a8ef4c2412c926c16beaae7b2b8be387bd25cc6), [`d315fd3`](https://github.com/LTplus-AG/ifc-lite/commit/d315fd340c41a18090b68cc856234765a88b7cbd), [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`165704a`](https://github.com/LTplus-AG/ifc-lite/commit/165704a9df87ab035dddc88b75b028da067c6308), [`d6729e3`](https://github.com/LTplus-AG/ifc-lite/commit/d6729e3cf2e9b5fd3bafc8a15371e9eb4f3ad968), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`5af1f4b`](https://github.com/LTplus-AG/ifc-lite/commit/5af1f4bd53d22d354bc5a01fcae14231c83b83a5), [`235d679`](https://github.com/LTplus-AG/ifc-lite/commit/235d67987352f8aeceea1fb4eefebca0aec2bca5), [`cd4af81`](https://github.com/LTplus-AG/ifc-lite/commit/cd4af8155f5b42ed8e4710d3c0846a2b7326c252), [`1cf1510`](https://github.com/LTplus-AG/ifc-lite/commit/1cf15109f8085a0b807989f4aaae5041233769cd), [`71b590a`](https://github.com/LTplus-AG/ifc-lite/commit/71b590aaed61180398e55155663215164cbde1e3), [`8ec8262`](https://github.com/LTplus-AG/ifc-lite/commit/8ec82628d0563497ee09aba60a0f961c66c241d6), [`3568c01`](https://github.com/LTplus-AG/ifc-lite/commit/3568c01859e37b7aaac3e081b9951d46353a7815), [`942d565`](https://github.com/LTplus-AG/ifc-lite/commit/942d56555fdaf0c0572708516f202df76a0fb6b2), [`d137af4`](https://github.com/LTplus-AG/ifc-lite/commit/d137af41a4fc4e623a50e365fa89ceb0cac0235b), [`51c2a82`](https://github.com/LTplus-AG/ifc-lite/commit/51c2a823c7aab6ce8d8be44257f09c6f0d6f7212), [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b), [`3fd7a97`](https://github.com/LTplus-AG/ifc-lite/commit/3fd7a971ee651fffec45421bac3bcf1106d231cf), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`646946f`](https://github.com/LTplus-AG/ifc-lite/commit/646946f3c1594bf126c29ee2c59d24759304daf5), [`8011ae0`](https://github.com/LTplus-AG/ifc-lite/commit/8011ae0486553f9cda0e605d3354b620ff887237), [`a5504d1`](https://github.com/LTplus-AG/ifc-lite/commit/a5504d1647ae1799b302a2555e7051cb988689ea), [`d8fbc55`](https://github.com/LTplus-AG/ifc-lite/commit/d8fbc550f6d8030ba61663d058fe02063291801a), [`12036e2`](https://github.com/LTplus-AG/ifc-lite/commit/12036e25f9cb157290020131156027751566958f), [`f549c19`](https://github.com/LTplus-AG/ifc-lite/commit/f549c1931835922b866b9a32f095f10af8376b9a), [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`f31ebfe`](https://github.com/LTplus-AG/ifc-lite/commit/f31ebfed250944df593761201b6809d04ca43c8b), [`77e8dab`](https://github.com/LTplus-AG/ifc-lite/commit/77e8dabc11c8e001b6822d95a19ee4afefa33308), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`067829c`](https://github.com/LTplus-AG/ifc-lite/commit/067829cb713fe5eea47e89ed9341ed7db768f180), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`99e0b87`](https://github.com/LTplus-AG/ifc-lite/commit/99e0b874ac286aa0c9b4f9a27aa2adea32e6465c), [`baf4bdd`](https://github.com/LTplus-AG/ifc-lite/commit/baf4bdd632727134c1b694bdee8f9e8d2e3b0d2f), [`94b6c80`](https://github.com/LTplus-AG/ifc-lite/commit/94b6c808d4e623af8ff1c16451f65d1ff0f0108b), [`a7552b1`](https://github.com/LTplus-AG/ifc-lite/commit/a7552b1dc1b0f699e69a1464824ee65d9915219e), [`91e8816`](https://github.com/LTplus-AG/ifc-lite/commit/91e88161834bebb81d71daef3c5d1b6d28862d8b), [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69), [`b8a6eb2`](https://github.com/LTplus-AG/ifc-lite/commit/b8a6eb271d723d30895d10b99715dc2b2dd50924), [`f7c35e3`](https://github.com/LTplus-AG/ifc-lite/commit/f7c35e31174a16d997fd5363e678b5859ff1926f), [`8eed486`](https://github.com/LTplus-AG/ifc-lite/commit/8eed4868e31bdb5f376373f405a94f20f4238229), [`02d151e`](https://github.com/LTplus-AG/ifc-lite/commit/02d151ec5117d5c484f7d4171284b720c4401e52), [`180c3f9`](https://github.com/LTplus-AG/ifc-lite/commit/180c3f9d7f132a7a23f1980b17a124c8c47724f3), [`d02a0a0`](https://github.com/LTplus-AG/ifc-lite/commit/d02a0a014ceba83c105c1b3d8281f99b1f75d836), [`3909896`](https://github.com/LTplus-AG/ifc-lite/commit/390989671617e681fbd650ca0b2fc0e2d381337f), [`46c2836`](https://github.com/LTplus-AG/ifc-lite/commit/46c2836224d8bcbaec3080fd06cb34a1208b1d4a), [`8ac4b63`](https://github.com/LTplus-AG/ifc-lite/commit/8ac4b630e17e53b892c144d27f1da9a7c93f70e1), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4), [`edb8173`](https://github.com/LTplus-AG/ifc-lite/commit/edb8173bdf50262ae99376294dc6034cc486077a), [`1ec41c0`](https://github.com/LTplus-AG/ifc-lite/commit/1ec41c05b5e3a6d4f23ac7805aa8823d16d0a643), [`23dbe53`](https://github.com/LTplus-AG/ifc-lite/commit/23dbe53840ef02091a53afe2b2bd0e5a131a9770), [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8), [`644894b`](https://github.com/LTplus-AG/ifc-lite/commit/644894bf2b43ec77ecd831906202af25a0602dc9), [`99340ce`](https://github.com/LTplus-AG/ifc-lite/commit/99340cef8f61ef400c62437d51c7c78bd5507799), [`d45ace6`](https://github.com/LTplus-AG/ifc-lite/commit/d45ace6b65a63b2fce1acb6e650e9bc54d8a4bd3), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`d136dfb`](https://github.com/LTplus-AG/ifc-lite/commit/d136dfb006619f6c5ad0d0a04abef6bfba66e7ec), [`e885a5e`](https://github.com/LTplus-AG/ifc-lite/commit/e885a5e05e4f72048077c0f47245bd8b02627c26), [`9248397`](https://github.com/LTplus-AG/ifc-lite/commit/9248397d96cf61a30142c3c0634a29f8c96cc065), [`3a08e6c`](https://github.com/LTplus-AG/ifc-lite/commit/3a08e6c2ee182a6e45741e7d1773a2e4bdc5b986), [`4877fa5`](https://github.com/LTplus-AG/ifc-lite/commit/4877fa5116e999450190c8bc6ac6b8d0514d17bd), [`a6654c0`](https://github.com/LTplus-AG/ifc-lite/commit/a6654c05850e2a46a12de659aa2b4c581b0d88f7), [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f), [`16008fa`](https://github.com/LTplus-AG/ifc-lite/commit/16008fa91b391bad93b2b3920b290ac0193a7b50), [`e734ba2`](https://github.com/LTplus-AG/ifc-lite/commit/e734ba2a5b473ec53e3ecff8577ed359f04bb82b), [`b64ba30`](https://github.com/LTplus-AG/ifc-lite/commit/b64ba30c3382bf91c8db11ab3883614f576b8fd0), [`7b15e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7b15e6b08b4529e2ebf422748fb6ba36d47cd196), [`61ada75`](https://github.com/LTplus-AG/ifc-lite/commit/61ada754aaac4adfbacbfd541f63e9b99d34a1c3), [`1ba591b`](https://github.com/LTplus-AG/ifc-lite/commit/1ba591b8b8ca2e232a49c000e285dca154749432), [`ac3bd46`](https://github.com/LTplus-AG/ifc-lite/commit/ac3bd46369194735cee6abc6a304abe967a7c2ea)]:
  - @ifc-lite/create@6.0.0
  - @ifc-lite/export@4.14.0
  - @ifc-lite/mutations@4.0.0
  - @ifc-lite/data@7.0.0
  - @ifc-lite/ids-authoring@0.3.5
  - @ifc-lite/ids@3.5.0
  - @ifc-lite/ifcx@4.7.0
  - @ifc-lite/parser@10.0.0
  - @ifc-lite/rhino3dm@0.2.0
  - @ifc-lite/sdk@10.0.0
  - @ifc-lite/geometry@8.2.0
  - @ifc-lite/cache@3.8.0
  - @ifc-lite/wasm@12.3.0
  - @ifc-lite/collab@0.11.0
  - @ifc-lite/flow@0.8.0
  - @ifc-lite/ai@0.2.1
  - @ifc-lite/clash@3.0.0
  - @ifc-lite/flow-nodes@0.12.3
  - @ifc-lite/viewer-core@0.2.29
  - @ifc-lite/rules@0.8.1
  - @ifc-lite/query@2.5.5
  - @ifc-lite/diff@0.13.2

## 0.29.0

### Minor Changes

- [#8705](https://github.com/LTplus-AG/ifc-lite/pull/8705) [`ec33ac5`](https://github.com/LTplus-AG/ifc-lite/commit/ec33ac54d4f88d535fc0e0fa62b453bf084342a2) Thanks [@louistrue](https://github.com/louistrue)! - Protect loaded model sources from file-writing tools, including filesystem aliases and source paths changed after loading. In-place writes now return PERMISSION_DENIED; export to a separate file instead.

### Patch Changes

- Updated dependencies [[`8eefa8e`](https://github.com/LTplus-AG/ifc-lite/commit/8eefa8ec68c25b595bf3bce92f406b767c3f9f1f)]:
  - @ifc-lite/query@2.5.4
  - @ifc-lite/flow-nodes@0.12.2
  - @ifc-lite/sdk@9.6.1

## 0.28.2

### Patch Changes

- Updated dependencies [[`f0d5de0`](https://github.com/LTplus-AG/ifc-lite/commit/f0d5de0aabe911dc42461cc43e48c42065ea4a02), [`fc6eceb`](https://github.com/LTplus-AG/ifc-lite/commit/fc6eceba53a538b826bc05073c2b55bb1a2fef73), [`be22560`](https://github.com/LTplus-AG/ifc-lite/commit/be22560cb4c4c260fb08de8a960990b9f106feee), [`1a3d4a8`](https://github.com/LTplus-AG/ifc-lite/commit/1a3d4a83a79bdad791125eebc64a6a69776c7b42), [`32f8544`](https://github.com/LTplus-AG/ifc-lite/commit/32f8544d1de26a0191d75251313c2d860d910f23), [`b85f83d`](https://github.com/LTplus-AG/ifc-lite/commit/b85f83d63b54a8c9c48094f1892e1f4821f0eaf0), [`36c3379`](https://github.com/LTplus-AG/ifc-lite/commit/36c3379514db92ff58a73cf66bdb7b6399e9bf87), [`2b80af1`](https://github.com/LTplus-AG/ifc-lite/commit/2b80af152da896757b773483275cda569008ef80), [`0684ccc`](https://github.com/LTplus-AG/ifc-lite/commit/0684ccc3fa758b75ef6d8fe9deb8b24e825b5983), [`5585ccc`](https://github.com/LTplus-AG/ifc-lite/commit/5585ccc95bcc9289ae8be4c3355323e926366f79), [`5943cc2`](https://github.com/LTplus-AG/ifc-lite/commit/5943cc28d1b3725ca84dd4d9e7f3e60e867f9fac), [`83ef670`](https://github.com/LTplus-AG/ifc-lite/commit/83ef670305f048f2a236d447a55291606d18d470), [`54ae125`](https://github.com/LTplus-AG/ifc-lite/commit/54ae125d1664c97dbd3f75c24be2b1b0a604c243), [`70c91e8`](https://github.com/LTplus-AG/ifc-lite/commit/70c91e8e617402ea2ca8949117fa2acbe61d97b7), [`29f24db`](https://github.com/LTplus-AG/ifc-lite/commit/29f24dbb5d4877bc8d2efaae4fa3b9e618407dba), [`0d38459`](https://github.com/LTplus-AG/ifc-lite/commit/0d38459eae8f8c7f4a286992597d2db7ec52ffe1), [`3b86b72`](https://github.com/LTplus-AG/ifc-lite/commit/3b86b727288b4d53851b5dd1588d252009c3abff), [`58442c2`](https://github.com/LTplus-AG/ifc-lite/commit/58442c2da84df10227f79d7b2d2c08a7327bebd2), [`c7ddb2b`](https://github.com/LTplus-AG/ifc-lite/commit/c7ddb2b9a0aa071d6c67048dfbdf3ba32035e87c), [`f140f2f`](https://github.com/LTplus-AG/ifc-lite/commit/f140f2f0d3bd969d2433abc09312ac04c59ea399), [`a199008`](https://github.com/LTplus-AG/ifc-lite/commit/a1990082d0c3ff5782410faccf41814d6086066a), [`3cbc311`](https://github.com/LTplus-AG/ifc-lite/commit/3cbc3114e7ce20eb5b9698679187213fac993e19), [`84d684e`](https://github.com/LTplus-AG/ifc-lite/commit/84d684ee97d29ab58445295f3ae8abb215999659), [`37cbaf2`](https://github.com/LTplus-AG/ifc-lite/commit/37cbaf2af4f5ef936379b084d90db33c3321e491), [`e4c796e`](https://github.com/LTplus-AG/ifc-lite/commit/e4c796e9435c8b67dfb720338eabbce6a6d57e13), [`2aa7abf`](https://github.com/LTplus-AG/ifc-lite/commit/2aa7abf2e4032783ac9d88fe31339e21013d048b), [`255876e`](https://github.com/LTplus-AG/ifc-lite/commit/255876e0b9ea5e147c3cc19225445bcc40eb03c1), [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31), [`377aad0`](https://github.com/LTplus-AG/ifc-lite/commit/377aad056d5bcaeec5f760d07d9b1afbc2574ca0), [`f7330db`](https://github.com/LTplus-AG/ifc-lite/commit/f7330db71ccf3b3bce6cf690fe17b2660827c650), [`d8f3e69`](https://github.com/LTplus-AG/ifc-lite/commit/d8f3e69228ea51820938f540baf26db9789adbc6)]:
  - @ifc-lite/bcf@5.2.1
  - @ifc-lite/wasm@12.2.0
  - @ifc-lite/rules@0.8.0
  - @ifc-lite/diff@0.13.1
  - @ifc-lite/export@4.13.3
  - @ifc-lite/flow-nodes@0.12.1
  - @ifc-lite/create@5.1.3
  - @ifc-lite/geometry@8.1.0
  - @ifc-lite/parser@9.9.0
  - @ifc-lite/cache@3.7.4
  - @ifc-lite/ids@3.4.4
  - @ifc-lite/ids-authoring@0.3.4

## 0.28.1

### Patch Changes

- [#8344](https://github.com/LTplus-AG/ifc-lite/pull/8344) [`659f787`](https://github.com/LTplus-AG/ifc-lite/commit/659f7878922efabcbde1879f093d881f554147ea) Thanks [@louistrue](https://github.com/louistrue)! - Initialize the shared diff runtime internally before the content comparison and layer merge operations that call the synchronous Rust facade. Initialization failures propagate and subsequent requests can retry through the shared runtime. Users of this package need no new setup.

- [#8302](https://github.com/LTplus-AG/ifc-lite/pull/8302) [`f2271ec`](https://github.com/LTplus-AG/ifc-lite/commit/f2271ec4fb5b9bd59fedb7802b3438bbdf0b18ba) Thanks [@louistrue](https://github.com/louistrue)! - Add an internal-only batch fingerprint entry point for in-repo adapters and compact lossless WASM transport. The internal subpath has no semver guarantee; existing public APIs retain their behavior.
- Updated dependencies [[`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec), [`d3eb48a`](https://github.com/LTplus-AG/ifc-lite/commit/d3eb48a12d3b5982603e023961e0709c5933429d), [`2b62959`](https://github.com/LTplus-AG/ifc-lite/commit/2b629592f6c47cfe8958adc128b5309c0bfcf4e0), [`774052a`](https://github.com/LTplus-AG/ifc-lite/commit/774052abc729411e8b9ba8512aeaada61d9e4cb2), [`7d391e2`](https://github.com/LTplus-AG/ifc-lite/commit/7d391e2ad2e449c9713a02113c0a81a8381673af), [`0ace993`](https://github.com/LTplus-AG/ifc-lite/commit/0ace993cc37265019ad3b3241f863caeb8179de9), [`3474815`](https://github.com/LTplus-AG/ifc-lite/commit/347481535c31077ffbd2f39ea0e38fc446778b65), [`2986934`](https://github.com/LTplus-AG/ifc-lite/commit/298693424041c38f0a44433e770e0b3e75b101ec), [`8a7d4ff`](https://github.com/LTplus-AG/ifc-lite/commit/8a7d4ff5bc5d095668d4e9f70cc4e8021176289f), [`ae8a763`](https://github.com/LTplus-AG/ifc-lite/commit/ae8a76355e8cbc167b6c6decc72b4f26a67e6ce9), [`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec), [`d6363d7`](https://github.com/LTplus-AG/ifc-lite/commit/d6363d7d5377b2f12620eb7ab9ddfc46a739cb58), [`b46c759`](https://github.com/LTplus-AG/ifc-lite/commit/b46c759601838b5d91dd54e4355feec2fea047af), [`8303762`](https://github.com/LTplus-AG/ifc-lite/commit/83037622abbc521cbce5764036fb33c44cbdb856), [`2d2ee70`](https://github.com/LTplus-AG/ifc-lite/commit/2d2ee702676e6f270fbab498bf975c0c33a9c074), [`c0acc2d`](https://github.com/LTplus-AG/ifc-lite/commit/c0acc2d4ab9f5d6944183fc45fbc6d9154f448c1), [`f2271ec`](https://github.com/LTplus-AG/ifc-lite/commit/f2271ec4fb5b9bd59fedb7802b3438bbdf0b18ba), [`2f028bb`](https://github.com/LTplus-AG/ifc-lite/commit/2f028bb080e8e5a1a0fb89539480de404e425400), [`68c8f8f`](https://github.com/LTplus-AG/ifc-lite/commit/68c8f8fed82fb903b26d45f059e8e1b0a09f0eaf), [`3474815`](https://github.com/LTplus-AG/ifc-lite/commit/347481535c31077ffbd2f39ea0e38fc446778b65)]:
  - @ifc-lite/wasm@12.1.0
  - @ifc-lite/export@4.13.2
  - @ifc-lite/geometry@8.0.2
  - @ifc-lite/merge@0.5.0
  - @ifc-lite/ids@3.4.3
  - @ifc-lite/diff@0.13.0
  - @ifc-lite/flow-nodes@0.12.0
  - @ifc-lite/ids-authoring@0.3.3
  - @ifc-lite/rules@0.7.11

## 0.28.0

### Minor Changes

- [#8240](https://github.com/LTplus-AG/ifc-lite/pull/8240) [`e29414b`](https://github.com/LTplus-AG/ifc-lite/commit/e29414bc35f6d137717b464f0379d48939a4e191) Thanks [@petruconduraru](https://github.com/petruconduraru)! - The stdio server no longer writes the geometry engine's `[IFC-LITE]` diagnostic lines to stdout, where they broke clients that parse the JSON-RPC stream strictly. `console.log`, `console.info` and `console.debug` are routed to stderr when the stdio transport owns the process stdout, and both `ifc-lite-mcp` and `ifc-lite mcp` do the same before they load models. The routing is exported as `routeConsoleToStderr`. HTTP transports are unchanged.

### Patch Changes

- Updated dependencies [[`91664f0`](https://github.com/LTplus-AG/ifc-lite/commit/91664f0d0efbdea31b6c537631431c58a974d512), [`704aa7e`](https://github.com/LTplus-AG/ifc-lite/commit/704aa7e7e108de83e001eeea0e3104ab339c34fe), [`fd67a97`](https://github.com/LTplus-AG/ifc-lite/commit/fd67a97aa9bb4f5019f6430e6795d327fb91b613), [`8d3ffe9`](https://github.com/LTplus-AG/ifc-lite/commit/8d3ffe9d1f6220e1fcf54201a551e94b454c03c0), [`853d7c9`](https://github.com/LTplus-AG/ifc-lite/commit/853d7c9781b34fb41c83425d38de58c39141fc69), [`41f1ed8`](https://github.com/LTplus-AG/ifc-lite/commit/41f1ed8615cf38c37026aebd9dc5b3e924d8f1bc), [`80b18cb`](https://github.com/LTplus-AG/ifc-lite/commit/80b18cbb72f63c4a0d52b23e4c129b70c6c3e054), [`a74ba25`](https://github.com/LTplus-AG/ifc-lite/commit/a74ba259ba0bdf634e7ea3509a1a0b4891651988), [`f713740`](https://github.com/LTplus-AG/ifc-lite/commit/f713740fb5b20dfef563fe99bac28be41f318998), [`87f917e`](https://github.com/LTplus-AG/ifc-lite/commit/87f917e646ee7b9769dfab8b236cfe27432a6196), [`8a268b6`](https://github.com/LTplus-AG/ifc-lite/commit/8a268b6750ed97823654492b708e2d7c801981d5), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`934eb31`](https://github.com/LTplus-AG/ifc-lite/commit/934eb3192eaf6fa3ea685f4e7bdac1c5dba3f622), [`e62a506`](https://github.com/LTplus-AG/ifc-lite/commit/e62a506dd6cacec073c6d4e2f1268141784d3445), [`2b8dd0f`](https://github.com/LTplus-AG/ifc-lite/commit/2b8dd0ff13722c15f19bb720e12df3e5b358ece9), [`af23dac`](https://github.com/LTplus-AG/ifc-lite/commit/af23dac7f84b3bdcc2a179359521600406e07c4e), [`1cf390d`](https://github.com/LTplus-AG/ifc-lite/commit/1cf390dc5cdd0b461673693e1f7cbc2734801257), [`0218827`](https://github.com/LTplus-AG/ifc-lite/commit/021882742fba0202a8d4532e7f277f5e7e16db62), [`c7c9b31`](https://github.com/LTplus-AG/ifc-lite/commit/c7c9b3171f8d0281d8a47c4e65f5522abde74400), [`91ca463`](https://github.com/LTplus-AG/ifc-lite/commit/91ca46369e02e60ea304910390235929903725a8), [`a772159`](https://github.com/LTplus-AG/ifc-lite/commit/a772159ec7a0f414c0d056f065ddf90896366051), [`e890f5e`](https://github.com/LTplus-AG/ifc-lite/commit/e890f5e7a018403675e3768d8f78eacb0b046d26), [`a6c07ae`](https://github.com/LTplus-AG/ifc-lite/commit/a6c07ae5defae5016d4df90771db704b9ad03ef1), [`69e151b`](https://github.com/LTplus-AG/ifc-lite/commit/69e151b7c0573402702a9a3ae8f1d54735e24be0), [`62ae255`](https://github.com/LTplus-AG/ifc-lite/commit/62ae255524a275cf6abc6f931829e1fadc8c6cdf), [`921bceb`](https://github.com/LTplus-AG/ifc-lite/commit/921bceb16a8844f1186355564af894e29c979320), [`70cbe7d`](https://github.com/LTplus-AG/ifc-lite/commit/70cbe7d2428722fc306356adabfa9c8f899731a2), [`8821987`](https://github.com/LTplus-AG/ifc-lite/commit/882198715d5e1a700147c441b0758c174772c217), [`8134e00`](https://github.com/LTplus-AG/ifc-lite/commit/8134e00214d63f4214cb2532f6610666c0859aa8), [`51f4d47`](https://github.com/LTplus-AG/ifc-lite/commit/51f4d4739199347f3bfc83cee7996755f2b520d4), [`e07f142`](https://github.com/LTplus-AG/ifc-lite/commit/e07f142fb7bd9c0f389048d40ffde3eaa140f429)]:
  - @ifc-lite/wasm@12.0.0
  - @ifc-lite/diff@0.12.0
  - @ifc-lite/geometry@8.0.1
  - @ifc-lite/data@6.4.0
  - @ifc-lite/export@4.13.1
  - @ifc-lite/parser@9.8.0
  - @ifc-lite/ifcx@4.6.0
  - @ifc-lite/extensions@0.12.0
  - @ifc-lite/clash@2.4.7
  - @ifc-lite/viewer-core@0.2.28
  - @ifc-lite/ids@3.4.2
  - @ifc-lite/merge@0.4.9
  - @ifc-lite/ids-authoring@0.3.2
  - @ifc-lite/rules@0.7.10
  - @ifc-lite/flow-nodes@0.11.1

## 0.27.3

### Patch Changes

- Updated dependencies [[`b40187e`](https://github.com/LTplus-AG/ifc-lite/commit/b40187ee85e2a72ed772072b06a22f22594963fe), [`78cb437`](https://github.com/LTplus-AG/ifc-lite/commit/78cb4378af79b998ed1ac4c373dcf2f7adf9254b), [`f2496f8`](https://github.com/LTplus-AG/ifc-lite/commit/f2496f876cfc02c1f79e265e3d7b6475722cdc7e), [`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`97abc5b`](https://github.com/LTplus-AG/ifc-lite/commit/97abc5bc0124ee3f13b50c3c5ac2d544245d6196), [`ce55b3d`](https://github.com/LTplus-AG/ifc-lite/commit/ce55b3d3df7839acd1986e5d862a39cfa4a1f187), [`1d6aa49`](https://github.com/LTplus-AG/ifc-lite/commit/1d6aa494af31ae62f9ad33611cacdfc1e7483796), [`585c04b`](https://github.com/LTplus-AG/ifc-lite/commit/585c04b8c9f6bb74a88922714a6778989b1a3c76), [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042), [`2d7ccb7`](https://github.com/LTplus-AG/ifc-lite/commit/2d7ccb7a4bd947dd0485c15de4bbbf2a552d892d), [`86d818c`](https://github.com/LTplus-AG/ifc-lite/commit/86d818cbb3d417f541948d0569099b221c330313), [`eaf210f`](https://github.com/LTplus-AG/ifc-lite/commit/eaf210fe63caa9a96f5a2c7869833b6feef78aa7), [`a656bff`](https://github.com/LTplus-AG/ifc-lite/commit/a656bff6863b177d3fe63a43d8faeb480030aae8), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d)]:
  - @ifc-lite/wasm@11.0.0
  - @ifc-lite/bcf@5.2.0
  - @ifc-lite/data@6.3.1
  - @ifc-lite/geometry@8.0.0
  - @ifc-lite/parser@9.7.0
  - @ifc-lite/export@4.13.0
  - @ifc-lite/clash@2.4.6
  - @ifc-lite/create@5.1.2
  - @ifc-lite/diff@0.11.1
  - @ifc-lite/viewer-core@0.2.27
  - @ifc-lite/ids@3.4.1
  - @ifc-lite/ids-authoring@0.3.1
  - @ifc-lite/rules@0.7.9
  - @ifc-lite/cache@3.7.3
  - @ifc-lite/query@2.5.3
  - @ifc-lite/ifcx@4.5.1

## 0.27.2

### Patch Changes

- Updated dependencies [[`8e2778c`](https://github.com/LTplus-AG/ifc-lite/commit/8e2778ca041f027ab95d59532ce43d18bb42dab6), [`14b0c89`](https://github.com/LTplus-AG/ifc-lite/commit/14b0c894b28e7d7a6f089fadb6a990f3e6cf43ac), [`bc9cc44`](https://github.com/LTplus-AG/ifc-lite/commit/bc9cc44ca449a43b66ea125644f17d362e4b19b2), [`97d8add`](https://github.com/LTplus-AG/ifc-lite/commit/97d8add207104d5801c0c8d62e40fa7066e848f8), [`8e2778c`](https://github.com/LTplus-AG/ifc-lite/commit/8e2778ca041f027ab95d59532ce43d18bb42dab6)]:
  - @ifc-lite/wasm@10.6.2
  - @ifc-lite/diff@0.11.0
  - @ifc-lite/merge@0.4.8

## 0.27.1

### Patch Changes

- [#8062](https://github.com/LTplus-AG/ifc-lite/pull/8062) [`2997d3d`](https://github.com/LTplus-AG/ifc-lite/commit/2997d3d328d15db123aaed25fab095bf6265f1dc) Thanks [@louistrue](https://github.com/louistrue)! - Preserve untouched type-owned property siblings when CLI mutate, gym, SDK, or MCP edits a type definition. Seed property and quantity overlays from HasPropertySets for schema-declared IfcTypeObject subtypes, including IFC2X3 style classes. Expose configureSourceMutationView from the SDK headless entry point for hosts that construct their own overlays.

- [#7760](https://github.com/LTplus-AG/ifc-lite/pull/7760) [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235) Thanks [@louistrue](https://github.com/louistrue)! - OBJ and USD exports of a model with nothing to draw now fail instead of writing an empty file. This is how GLB export already behaved.
  
  A model with no render geometry, or one whose filters hide every mesh, used to export as a header-only OBJ or a USD stage with no meshes. Both were reported as successful. `exportObj` and `exportUsd` now throw an `Error` whose message starts with `NO_RENDER_GEOMETRY`, the same error `exportGlb` throws, so `isNoRenderGeometryError` matches all three. The rest of the stack handles the error:
  
  - **CLI:** `ifc-lite export --format obj|usd` exits with "produced 0 vertices" or "produced 0 meshes" and writes no file.
  - **MCP:** the `export_obj` and `export_usd` tools return that message as a tool error.
  - **Viewer:** the USD dialog shows that message instead of the raw engine error.
  
  Data formats are unchanged. CSV, JSON, JSON-LD, IFCX, STEP, HBJSON and DFJSON still export a model without geometry, because an empty table or graph is still a valid document.
  
  `@ifc-lite/export` adds `countUsdMeshes`, the USD counterpart of `countObjVertices` and `countGlbMeshes`.
  
  In the Rust crate, `export_gltf_streaming`, `export_gltf_streaming_with_index`, `export_obj`, `export_obj_with_stats` and `export_usd` now return `Result<_, ExportError>`.

- [#8061](https://github.com/LTplus-AG/ifc-lite/pull/8061) [`99418ec`](https://github.com/LTplus-AG/ifc-lite/commit/99418ec78ba357afa190b9f0e5bd67078cad1da1) Thanks [@louistrue](https://github.com/louistrue)! - Preserve unknown entity provenance when replaying IFCX layers instead of attributing entities to the file header author and timestamp. Explicit node provenance survives edits and snapshot replay.

- [#7612](https://github.com/LTplus-AG/ifc-lite/pull/7612) [`9870274`](https://github.com/LTplus-AG/ifc-lite/commit/9870274773aa6e8a565c9979abce910c0ea2742c) Thanks [@louistrue](https://github.com/louistrue)! - Report a model whose scan dropped or skipped records. `LoadedModel.scanWarnings` carries the parser's `scan:` diagnostics, `model_load` returns them in its text and structured result, and models preloaded on the stdio CLI warn on stderr. Before, the loader silenced them along with the parser's console output, so an agent queried a short model with no sign it was short. A tool that misses an entity in such a model (`ENTITY_NOT_FOUND`) now carries a hint that the entity may be one of the dropped records.

- [#7632](https://github.com/LTplus-AG/ifc-lite/pull/7632) [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6) Thanks [@louistrue](https://github.com/louistrue)! - Add validated STEP/IFCZIP loading with structured record-scan completeness and diagnostic codes. Reuse parser input validation in the CLI and MCP while preserving tolerant low-level parsing, the existing MCP recovery loader, and diagnostic messages.

- [#7634](https://github.com/LTplus-AG/ifc-lite/pull/7634) [`7a0ee87`](https://github.com/LTplus-AG/ifc-lite/commit/7a0ee878b68fb572d8b617cd8d07456a02acbea8) Thanks [@louistrue](https://github.com/louistrue)! - Share the live-overlay headless query and record-folding implementation through the SDK headless subpath. MCP now consumes the SDK-owned reader without changing existing model or query entry points.

- [#7636](https://github.com/LTplus-AG/ifc-lite/pull/7636) [`711da91`](https://github.com/LTplus-AG/ifc-lite/commit/711da919ee815bfaaa71ec6173b572f6b1811c69) Thanks [@louistrue](https://github.com/louistrue)! - Add a supported headless open/query/edit/export/close model session with structured backend capability refusals and closed-session errors. Move the existing MCP backend composition into the SDK and preserve the MCP constructor and native geometry adapters.
- Updated dependencies [[`bdfbde5`](https://github.com/LTplus-AG/ifc-lite/commit/bdfbde52b870c6835ff2284da986e199cc51c608), [`d9cd4ce`](https://github.com/LTplus-AG/ifc-lite/commit/d9cd4ce76e4a571708f0c65fce8705c337309b12), [`932c7db`](https://github.com/LTplus-AG/ifc-lite/commit/932c7db80a485ee877ca7cbd4b3fee140825726a), [`2997d3d`](https://github.com/LTplus-AG/ifc-lite/commit/2997d3d328d15db123aaed25fab095bf6265f1dc), [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`9ecc3a5`](https://github.com/LTplus-AG/ifc-lite/commit/9ecc3a5f4d66bfb12023e17e10b10130bb332caf), [`27a3469`](https://github.com/LTplus-AG/ifc-lite/commit/27a3469735ffd6523fb911b3dda4781bdcb5f78f), [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235), [`9c26c31`](https://github.com/LTplus-AG/ifc-lite/commit/9c26c3134175d61efd68fa536e89ecff0bd13ca6), [`d8c1101`](https://github.com/LTplus-AG/ifc-lite/commit/d8c110166a07e494be45e509e31db2c614b31217), [`2143db2`](https://github.com/LTplus-AG/ifc-lite/commit/2143db224f0ab1b79469af1515f7ec9d671c8429), [`b0b670f`](https://github.com/LTplus-AG/ifc-lite/commit/b0b670f0cfd704ceb7c78a622f5730d0cd9510de), [`25a5ca2`](https://github.com/LTplus-AG/ifc-lite/commit/25a5ca28cc5837489015ed82cd6591e126fa595a), [`df73d74`](https://github.com/LTplus-AG/ifc-lite/commit/df73d74cabd968c56251fb92936b7ed7aebc6990), [`38b4254`](https://github.com/LTplus-AG/ifc-lite/commit/38b4254c4643608d2a707a0f985c15494234d670), [`be5c740`](https://github.com/LTplus-AG/ifc-lite/commit/be5c740cb9f1c57e4d1531ed574e2708839996be), [`cf5bc29`](https://github.com/LTplus-AG/ifc-lite/commit/cf5bc292eac4c854e303703d70e6274e6d5e4516), [`377be5c`](https://github.com/LTplus-AG/ifc-lite/commit/377be5c5c31ef136eb963959a6385c435d59049c), [`61bfa85`](https://github.com/LTplus-AG/ifc-lite/commit/61bfa85b235abda0acc9746131b78434b198e059), [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`2fbeee8`](https://github.com/LTplus-AG/ifc-lite/commit/2fbeee85d6264e1bf68c5ccbedc26e72a7cbf6bd), [`ad3d150`](https://github.com/LTplus-AG/ifc-lite/commit/ad3d1503394047426b12adb5d3da076a552ac3e0), [`da8050f`](https://github.com/LTplus-AG/ifc-lite/commit/da8050f03cda78c1a40bd82f71bc30cf48151e0e), [`bbb5694`](https://github.com/LTplus-AG/ifc-lite/commit/bbb5694a7404dcfad2a385caf7c341f0e456b3ee), [`a25c706`](https://github.com/LTplus-AG/ifc-lite/commit/a25c70603dc6596d1248ed86afadcfaeb0f6e954), [`ca6991f`](https://github.com/LTplus-AG/ifc-lite/commit/ca6991fdbe10633a0b879914daa8d8211091ba81), [`b2d6a29`](https://github.com/LTplus-AG/ifc-lite/commit/b2d6a29145d58f6fbc77dbdc2b0e1c2c5a3b6577), [`e143b95`](https://github.com/LTplus-AG/ifc-lite/commit/e143b95daac9a95198184f72f86582cde71e7d64), [`2cded81`](https://github.com/LTplus-AG/ifc-lite/commit/2cded81961ac7cf61402cee8253081a89b5e9b8c), [`ccf60b6`](https://github.com/LTplus-AG/ifc-lite/commit/ccf60b6bc018d3f9aefd901a5702ab5c0ecf0ee5), [`8f4b790`](https://github.com/LTplus-AG/ifc-lite/commit/8f4b79057704211d1c35d33619229630df3ba310), [`f1d7254`](https://github.com/LTplus-AG/ifc-lite/commit/f1d7254b73845867a1c3120abb561672da035092), [`dffec73`](https://github.com/LTplus-AG/ifc-lite/commit/dffec73200c9b074946565f54770a93f49a50365), [`890652f`](https://github.com/LTplus-AG/ifc-lite/commit/890652f68009c51865934ba701b1425c16431400), [`590c1bc`](https://github.com/LTplus-AG/ifc-lite/commit/590c1bc7c2d0ba45d8145929741f56dc63af4686), [`b174053`](https://github.com/LTplus-AG/ifc-lite/commit/b174053bb4ea1807143cfdd144dff86524068e92), [`73d4160`](https://github.com/LTplus-AG/ifc-lite/commit/73d41608d43994845427036240f097d9e3f70393), [`44814de`](https://github.com/LTplus-AG/ifc-lite/commit/44814de7b69ed19da383b522a2d5fbfad09d82a5), [`a3148f1`](https://github.com/LTplus-AG/ifc-lite/commit/a3148f11f644bf3d0237a34eadce0f665ff2d104), [`5b730c6`](https://github.com/LTplus-AG/ifc-lite/commit/5b730c6fdb9b8f12de89e772347ece03929ad28c), [`495634f`](https://github.com/LTplus-AG/ifc-lite/commit/495634fa4ca5f9e967beecdbfa552d9057d732fd), [`19b261d`](https://github.com/LTplus-AG/ifc-lite/commit/19b261d4b23899b7d5b6241eb8a5f79ebc9d3a91), [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`2344a55`](https://github.com/LTplus-AG/ifc-lite/commit/2344a5577e5efad5fd1be92f8049dbbda563e298), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`7d6dea0`](https://github.com/LTplus-AG/ifc-lite/commit/7d6dea0a6d0cde8d3ef7cd3859017574f0fa83af), [`76d38b1`](https://github.com/LTplus-AG/ifc-lite/commit/76d38b12439a6116e66a582a41c23c7d06d7af6d), [`f127294`](https://github.com/LTplus-AG/ifc-lite/commit/f12729447e1fb8727daabea8df6736e845b9f15d), [`3addab1`](https://github.com/LTplus-AG/ifc-lite/commit/3addab1d31256dc592845f028a11269a8cca39b4), [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646), [`ab3857f`](https://github.com/LTplus-AG/ifc-lite/commit/ab3857fc91b9aa7a2be2b566816f866e8d11a805), [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646), [`b0266d9`](https://github.com/LTplus-AG/ifc-lite/commit/b0266d9317d3b839082d2f5440fd7dd83a3f9fe0), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`d283e9d`](https://github.com/LTplus-AG/ifc-lite/commit/d283e9d0bf72f6ee691220d84303d69f5d6d116e), [`30c2e62`](https://github.com/LTplus-AG/ifc-lite/commit/30c2e62df1b10b971b4bacb75e421b4ee25ed251), [`c0f5bde`](https://github.com/LTplus-AG/ifc-lite/commit/c0f5bde4ec6794900697fbfa29be9be5a439980f), [`2567025`](https://github.com/LTplus-AG/ifc-lite/commit/256702564c78b193bae2474de4adbe6e4db83775), [`4f31972`](https://github.com/LTplus-AG/ifc-lite/commit/4f3197201f5f89e332564a12b8d8fae02a671468), [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d), [`bf1a4d2`](https://github.com/LTplus-AG/ifc-lite/commit/bf1a4d2a144e5d3af28b94b621f1c5340e14cb90), [`8bc1176`](https://github.com/LTplus-AG/ifc-lite/commit/8bc11763c0fe3e673a819b8345e207d7a5f8ba4f), [`c53cfaa`](https://github.com/LTplus-AG/ifc-lite/commit/c53cfaa3a2034638f4c4ab40f7674b29e0528fed), [`5fac092`](https://github.com/LTplus-AG/ifc-lite/commit/5fac092d7e3b7ddc05c074a54ba6ee3c78f198cc), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`61d2092`](https://github.com/LTplus-AG/ifc-lite/commit/61d209288c1b117d405628ead302d0ee700bd2a0), [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220), [`7a0ee87`](https://github.com/LTplus-AG/ifc-lite/commit/7a0ee878b68fb572d8b617cd8d07456a02acbea8), [`90df834`](https://github.com/LTplus-AG/ifc-lite/commit/90df834daa0de2d903890ae6a8b3c0037b43094c), [`dbf11ee`](https://github.com/LTplus-AG/ifc-lite/commit/dbf11ee5344ad40ebfd3f0e87d46f3e18b6b96ad), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7), [`c6d6eee`](https://github.com/LTplus-AG/ifc-lite/commit/c6d6eeeba624694e435f93a86ca35ad882cf1419), [`65379de`](https://github.com/LTplus-AG/ifc-lite/commit/65379de4fb28d0896e144ff95b62f836627b3c6b), [`53f067f`](https://github.com/LTplus-AG/ifc-lite/commit/53f067f0ff5f8ee8e690f3debbc192f27316e3b9), [`406957e`](https://github.com/LTplus-AG/ifc-lite/commit/406957e683b7d27234565f4ec16194a7147fe3e2), [`2d5333f`](https://github.com/LTplus-AG/ifc-lite/commit/2d5333ff92026401fea57bc9ba47a60f734f6c97), [`711da91`](https://github.com/LTplus-AG/ifc-lite/commit/711da919ee815bfaaa71ec6173b572f6b1811c69), [`d4e162f`](https://github.com/LTplus-AG/ifc-lite/commit/d4e162f4b64a9755e16eca25265a4698fdca2432)]:
  - @ifc-lite/wasm@10.5.0
  - @ifc-lite/clash@2.4.5
  - @ifc-lite/parser@9.6.0
  - @ifc-lite/rules@0.7.8
  - @ifc-lite/sdk@9.6.0
  - @ifc-lite/data@6.3.0
  - @ifc-lite/geometry@7.9.0
  - @ifc-lite/export@4.12.0
  - @ifc-lite/ifcx@4.5.0
  - @ifc-lite/create@5.1.1
  - @ifc-lite/flow-nodes@0.11.0
  - @ifc-lite/ids@3.4.0
  - @ifc-lite/ids-authoring@0.3.0
  - @ifc-lite/bcf@5.1.0
  - @ifc-lite/encoding@2.4.0
  - @ifc-lite/flow@0.7.1

## 0.27.0

### Minor Changes

- [#7558](https://github.com/LTplus-AG/ifc-lite/pull/7558) [`d02a6be`](https://github.com/LTplus-AG/ifc-lite/commit/d02a6bec46e9791075431853cb1b131e409d382e) Thanks [@louistrue](https://github.com/louistrue)! - Read supplied SavedAnalysisRun and SavedValidationReport evidence as historical Review facts through Flow and MCP, with full source and columnar identity binding, read-only model leases, explicit unbound evidence and no native execution attestation. CLI and viewer Flow hosts support supplied historical inputs without allocating editors or rerunning validation.
  
  Reject unsupported native Review before graph effects through parameter-derived host prerequisites, retaining supplied historical and Player modes and validated resume receipts.

### Patch Changes

- Updated dependencies [[`4a5e545`](https://github.com/LTplus-AG/ifc-lite/commit/4a5e545761859432c7dcbfa31df7f499ed1673ec), [`d02a6be`](https://github.com/LTplus-AG/ifc-lite/commit/d02a6bec46e9791075431853cb1b131e409d382e), [`b430679`](https://github.com/LTplus-AG/ifc-lite/commit/b430679857a4550153b7c1ac229ce8d135a8de3d), [`d02a6be`](https://github.com/LTplus-AG/ifc-lite/commit/d02a6bec46e9791075431853cb1b131e409d382e)]:
  - @ifc-lite/ids@3.3.4
  - @ifc-lite/sdk@9.5.0
  - @ifc-lite/flow-nodes@0.10.0
  - @ifc-lite/ids-authoring@0.2.4
  - @ifc-lite/rules@0.7.5

## 0.26.2

### Patch Changes

- [#7556](https://github.com/LTplus-AG/ifc-lite/pull/7556) [`572aae3`](https://github.com/LTplus-AG/ifc-lite/commit/572aae328182b8b35e155bffcd3a4a269bfbc59f) Thanks [@louistrue](https://github.com/louistrue)! - Include pending session creates, edits, and deletions in MCP IFCX, USD, GLB, and OBJ exports without exporting and reloading IFC first.
- Updated dependencies [[`af57b69`](https://github.com/LTplus-AG/ifc-lite/commit/af57b6917c9aa049514c3cf35ae5b38d7ad36ea1)]:
  - @ifc-lite/rules@0.7.4

## 0.26.1

### Patch Changes

- Updated dependencies [[`96fb15a`](https://github.com/LTplus-AG/ifc-lite/commit/96fb15a4354da15452cc3870bfb7a7938b021f33)]:
  - @ifc-lite/flow@0.7.0
  - @ifc-lite/flow-nodes@0.9.1

## 0.26.0

### Minor Changes

- [#7465](https://github.com/LTplus-AG/ifc-lite/pull/7465) [`607f2de`](https://github.com/LTplus-AG/ifc-lite/commit/607f2de78fa5703a605bd5cdffe59a66168d72dd) Thanks [@louistrue](https://github.com/louistrue)! - Persist Flow BCF create intents per stable principal and expose capability-gated publication check, reconciliation, and explicit absent confirmation tools.

## 0.25.0

### Minor Changes

- [#7480](https://github.com/LTplus-AG/ifc-lite/pull/7480) [`deb7154`](https://github.com/LTplus-AG/ifc-lite/commit/deb7154ca3a3a4dfe16cd1a847f84db828485d61) Thanks [@louistrue](https://github.com/louistrue)! - Expose bounded read-only native Review facts from actual IDS, information-rule and Flow producers. Bind current model ownership and principal scope, enroll known authorized Flow credentials before execution, and release pending capture reservations on failure or cancellation without claiming earlier native facts as the latest successful attempt.

### Patch Changes

- Updated dependencies [[`cf190f4`](https://github.com/LTplus-AG/ifc-lite/commit/cf190f42dfbd830fb1fd21046ff3ce5993acd9e2), [`eb1a1ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb1a1ce20f80c0b5a71fc73f4e4d25043997db6d), [`d3afa55`](https://github.com/LTplus-AG/ifc-lite/commit/d3afa5541ad6b97e8338a3a74927670b6faf9e26), [`b5e0626`](https://github.com/LTplus-AG/ifc-lite/commit/b5e0626725cb6233fef25c8ce69d354146dad310)]:
  - @ifc-lite/flow-nodes@0.9.0
  - @ifc-lite/ids@3.3.3
  - @ifc-lite/sdk@9.3.0
  - @ifc-lite/ids-authoring@0.2.3
  - @ifc-lite/rules@0.7.3

## 0.24.1

### Patch Changes

- Updated dependencies [[`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e), [`e8d3d6c`](https://github.com/LTplus-AG/ifc-lite/commit/e8d3d6cf23aee7ed529d884c7c4f4a21cf6b50d3), [`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711), [`f221e64`](https://github.com/LTplus-AG/ifc-lite/commit/f221e64e0bc1829ccf5271b3fd1deb877d9cc2d3), [`d656e9a`](https://github.com/LTplus-AG/ifc-lite/commit/d656e9ab00d4d89e04846aa4b44ef9ccaea6a44b), [`0eeb6cb`](https://github.com/LTplus-AG/ifc-lite/commit/0eeb6cb8e6c752ba33e249820fc1f776493fc515)]:
  - @ifc-lite/parser@9.5.0
  - @ifc-lite/geometry@7.8.1
  - @ifc-lite/bcf@5.0.1
  - @ifc-lite/ids@3.3.2
  - @ifc-lite/sdk@9.2.0
  - @ifc-lite/flow-nodes@0.8.0
  - @ifc-lite/cache@3.7.2
  - @ifc-lite/ids-authoring@0.2.2
  - @ifc-lite/rules@0.7.2

## 0.24.0

### Minor Changes

- [#6740](https://github.com/LTplus-AG/ifc-lite/pull/6740) [`3f681d9`](https://github.com/LTplus-AG/ifc-lite/commit/3f681d952dc2bae1dc715210354cf2705b1edac0) Thanks [@louistrue](https://github.com/louistrue)! - Expose the Model workspace's atomic physical hosted-element edit through loaded-store SDK and MCP methods, preserving identity and compound Undo.

- [#6738](https://github.com/LTplus-AG/ifc-lite/pull/6738) [`b4899b0`](https://github.com/LTplus-AG/ifc-lite/commit/b4899b017f037ad629ee2b8a5fa34cdf56e8af72) Thanks [@louistrue](https://github.com/louistrue)! - Expose loaded-model curtain wall, design grid and grid-bound column creation through the typed SDK and public MCP commands, using the Model workspace builders and compound Undo.

- [#6761](https://github.com/LTplus-AG/ifc-lite/pull/6761) [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849) Thanks [@louistrue](https://github.com/louistrue)! - Expose native mesh alignment through one shared atomic planner for viewer, SDK, sandbox and MCP.

- [#6666](https://github.com/LTplus-AG/ifc-lite/pull/6666) [`7d33d8c`](https://github.com/LTplus-AG/ifc-lite/commit/7d33d8cd6917c6a0df5d1b3e6aca741e554c8ba7) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic loaded-model creation for the existing eight ordinary builders across viewer, SDK and the MCP headless backend. Public MCP flows can create the four kinds exposed by existing element-spec nodes: wall, column, beam and slab, with complete recorded undo. Late creation refusals retain all prior records and leave no helper entities. Preserve existing placement and owner-history defaults, and include the IFC2X3 slab PredefinedType attribute in saved records.

- [#6672](https://github.com/LTplus-AG/ifc-lite/pull/6672) [`90163b6`](https://github.com/LTplus-AG/ifc-lite/commit/90163b66a472635d8ee314db4cd430fde0eb324a) Thanks [@louistrue](https://github.com/louistrue)! - Support the six existing type/material SDK methods on loaded MCP models through the shared schema-aware factory, with one public Undo operation per call and live IFC2X3 owner-history resolution.
  
  Validate every material layer and layer-set schema field before creating helpers, so late unsupported attributes leave the overlay, journal and allocator unchanged. Metre dimensions, schema declarations and existing SDK anchor policies are retained.

- [#7152](https://github.com/LTplus-AG/ifc-lite/pull/7152) [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502) Thanks [@louistrue](https://github.com/louistrue)! - The MCP server gains eight IDS authoring tools that need no model: `ids_audit`, `ids_lint`, `ids_read`, `ids_apply_ops`, `ids_write`, `ids_schema_search`, `ids_schema_entity` and `ids_schema_pset`. Documents travel between calls as Studio JSON with content-derived node ids. `ids_apply_ops` is the only tool that changes a document: every op is validated against the op JSON Schema (which is part of the tool's input schema) and the batch passes the grounding gate first. A batch with a name the IFC schema tables do not have is refused as a whole, and the result carries each problem's gate code, path and ranked candidates. `ids_write` re-reads and audits what it writes and refuses a document with audit errors.
  
  `@ifc-lite/ids-authoring` exports the pieces behind them: `applyOpsGated(doc, ops, ctx)` (validate, gate, apply; never applies part of a batch) and the schema lookups `searchSchema`, `describeEntity` and `describePset`.

- [#7152](https://github.com/LTplus-AG/ifc-lite/pull/7152) [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502) Thanks [@louistrue](https://github.com/louistrue)! - New MCP tool `ids_diff` compares two IDS revisions semantically. It returns added, removed and changed entries with XML paths and one plain-language line each; renamed specifications and edited requirements are paired, not reported as a removal plus an addition. `ids_preview`, `ids_infer`, `ids_coverage` and `ids_test` are declared with their final input schemas. They answer `UNSUPPORTED_OPERATION` until the IDS model loop and the test-suite runner ship.

- [#7083](https://github.com/LTplus-AG/ifc-lite/pull/7083) [`4b17e29`](https://github.com/LTplus-AG/ifc-lite/commit/4b17e29c730cb04a4012ed871139b70eb640f191) Thanks [@louistrue](https://github.com/louistrue)! - Enable explicitly configured AI Flow runs in MCP with durable pending artifacts and a separate digest-approved `resume_flow` call. Continuations recheck graph, native effective model state, current scope and the original root budget, then consume one disk CAS claim. Share the existing compatible provider transport and file checkpoint store with the CLI through separate package entries.

- [#7095](https://github.com/LTplus-AG/ifc-lite/pull/7095) [`e01b0fe`](https://github.com/LTplus-AG/ifc-lite/commit/e01b0fe6660e8b5d273480662181b4a85763301d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The MCP HTTP transport now bounds its session table. `initialize` was the only request that created a session and only `DELETE` removed one, so a client that never ended its sessions grew the table, and the server and layer workspace behind each entry, without limit. New `HttpTransportOptions.maxSessions` (default 1000) caps live sessions plus sessions still being built. At the cap, one session is ended to make room only if it has been inactive for `sessionIdleMs` (default 30 minutes), holds no unpublished layer drafts, has no request in flight (a POST still uploading its body counts) and has no open SSE stream; the idle window restarts when a request settles or a stream closes. A session holding unpublished drafts is never ended for another client, however long it has been inactive. When no session qualifies, `initialize` is refused with 503 and a JSON body `{"error":"session-capacity","message":...}`, and nothing is ended. A request naming a session the server no longer holds, `initialize` included since it must carry no id (ended by `DELETE`, reclaimed, or never issued) now gets the MCP spec's 404 with a JSON body `{"error":"unknown-session","message":...}` telling the client to send `initialize` again; it used to get 400 `Mcp-Session-Id required` on `POST` and a plain-text 404 on `GET`. A `GET` with no `Mcp-Session-Id` header now gets 400 `Mcp-Session-Id required`, as `POST` does, instead of a plain-text 404. `maxSessions` must be an integer of at least 1 and `sessionIdleMs` a finite number of at least 0; `HttpTransport` throws a `RangeError` for anything else, since `NaN` would silently disable the cap or the idle wait.

- [#6759](https://github.com/LTplus-AG/ifc-lite/pull/6759) [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881) Thanks [@louistrue](https://github.com/louistrue)! - Expose native Room query, creation, update and layout edits through the public loaded-model MCP route with cancellation and deterministic native-handle disposal.

- [#6710](https://github.com/LTplus-AG/ifc-lite/pull/6710) [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb) Thanks [@louistrue](https://github.com/louistrue)! - Add optional SDK and loaded-model MCP stair and railing authoring, with atomic tracked replacement and unique stair assembly removal. Reuse canonical builders and retain prior model work when creation or ownership checks refuse a replacement.

- [#6759](https://github.com/LTplus-AG/ifc-lite/pull/6759) [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881) Thanks [@louistrue](https://github.com/louistrue)! - Expose read-only native Room queries, reuse unchanged prepared storey geometry, and distinguish cancellation, retryable model conflicts and unavailable native runtime from invalid input. Unexpected native Room preparation failures report INTERNAL_ERROR rather than invalid input.

- [#7135](https://github.com/LTplus-AG/ifc-lite/pull/7135) [`5a8dd4e`](https://github.com/LTplus-AG/ifc-lite/commit/5a8dd4e9cbe8ca1f3f7fc4c78a0badc84e8d75d3) Thanks [@louistrue](https://github.com/louistrue)! - Carry native Flow AI response schemas through shared requests and host transports, recording whether the request used JSON Schema or text. Preserve native evidence checks and review checkpoints; compatible headless providers can explicitly enable schema requests.
  
  Add the typed unsupported-schema refusal for known host limitations. The viewer checks Anthropic grammar limits before spending the request budget, and native Flow nodes report the limitation without inventing sent evidence.

- [#6757](https://github.com/LTplus-AG/ifc-lite/pull/6757) [`525cfba`](https://github.com/LTplus-AG/ifc-lite/commit/525cfba75d3e124d3dae51134cb43a87c258a8d9) Thanks [@louistrue](https://github.com/louistrue)! - Expose atomic loaded-model Copy, Array, Move, Rotate, Size, Wall Endpoints, Split and Trim/Extend through the canonical viewer cores and public MCP tools.

### Patch Changes

- [#7111](https://github.com/LTplus-AG/ifc-lite/pull/7111) [`9598390`](https://github.com/LTplus-AG/ifc-lite/commit/9598390e057b49a10370bc7b24112b3eb91ea83d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Numbers in MCP tool text and in the CLI's human-readable output (`ifc-lite info`, the geometry report) are now always grouped the en-US way (`2,500`). They used to follow the host's `LC_ALL` / `LANG`, so a Swedish or German machine printed `2 500` or `2.500`. Structured MCP results and `--json` output are unchanged: they already carried plain numbers.

- [#7039](https://github.com/LTplus-AG/ifc-lite/pull/7039) [`0e2f612`](https://github.com/LTplus-AG/ifc-lite/commit/0e2f612fe205f08ab10314abd95f0319dba2cba5) Thanks [@louistrue](https://github.com/louistrue)! - Flow AI nodes with native CLI reviewed pause/resume ([#6923](https://github.com/LTplus-AG/ifc-lite/issues/6923)). Viewer approval controls ship in the next layer; MCP reports AI nodes as unavailable.
  
  - `@ifc-lite/flow-nodes`: new `@ifc-lite/flow-nodes/ai` entry with `ai.classify`, `ai.summarize` and `ai.extract`, which call the host's `FlowHost.ai` service, spend the run's root budget, validate every key, label, citation and span the model returns, report coverage, and pause the run for review.
  - `@ifc-lite/extensions`: the capability catalogue lists `network.ai` (send graph data to the host's AI model provider, red).
  - `@ifc-lite/cli`: `flow run --checkpoint`, `flow review --approve <digest> | --reject` and `flow resume`, with an OpenAI-compatible AI service configured by `IFC_LITE_AI_MODEL` / `IFC_LITE_AI_API_KEY` / `IFC_LITE_AI_BASE_URL` and a per-run budget (`--ai-max-requests`, `--ai-max-output-tokens`). A paused run exits 3.
  - `@ifc-lite/mcp`: `describe_flow` / `run_flow` report AI nodes as unavailable on this host instead of as unknown types.

- [#7250](https://github.com/LTplus-AG/ifc-lite/pull/7250) [`e8dce32`](https://github.com/LTplus-AG/ifc-lite/commit/e8dce320229c9e70bd54d8d627982f864ff54431) Thanks [@louistrue](https://github.com/louistrue)! - Retain dispatched request grants, deadlines, safe finish reasons, producer-declared prompt versions and versioned logical-input/output-text SHA256 digests in canonical generation receipts. Flow hosts forward native producer versions without persisting raw prompts, responses, credentials or endpoints.
  
  Bind receipt model/route to the actual dispatched identities. Native JSON producers explicitly prepare one parsed snapshot for both dispatch and logical digest; generic opaque custom transports keep unknown input metadata without reflection or changed sent-input semantics.

- [#6704](https://github.com/LTplus-AG/ifc-lite/pull/6704) [`9d07c95`](https://github.com/LTplus-AG/ifc-lite/commit/9d07c9521aa28827087d73959ba5087d974a6d19) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Malformed percent-escapes and unparseable request targets no longer escape as a bare `URIError` or `TypeError`. The collab server answers a request target `new URL` rejects with 400 instead of 500, closes a websocket with a malformed room path with 4400 instead of 1011, and the blob-GC scan reads each room log by its file name instead of decoding the name into a room id (a log with a malformed name is read, or named in the abort message, instead of stopping the sweep with `URI malformed`). The MCP entity resource answers a malformed GlobalId as "no such entity", and the Speckle URL parser refuses it with its named "no usable id" error, and the semantic relay's HTTPS listener answers an unparseable request target with 400 instead of 500.
  
  Add `FilePersistence.loadLogFile(file, requireComplete?)` for reading an enumerated log by its actual path. Blob GC requires complete framing and refuses incomplete frame bodies or trailing partial headers, while ordinary room loads retain complete-prefix recovery.

- [#6759](https://github.com/LTplus-AG/ifc-lite/pull/6759) [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881) Thanks [@louistrue](https://github.com/louistrue)! - Dispose all native model resources when a session cleanup step fails, log each failure with context, and report the collected errors after cleanup.

- [#6759](https://github.com/LTplus-AG/ifc-lite/pull/6759) [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881) Thanks [@louistrue](https://github.com/louistrue)! - Expose a monotonic live-overlay invalidation token and use it for native Room preparation and geometry caching. History-free canonical edits and Undo/Redo now invalidate stale native preparation and cached geometry without changing the recorded Undo history.
- Updated dependencies [[`667bd74`](https://github.com/LTplus-AG/ifc-lite/commit/667bd747e7aa50c3ca1cf688400517c33fd9b8f5), [`42f66fb`](https://github.com/LTplus-AG/ifc-lite/commit/42f66fb3a0b10786445ab1714c0b2a2d9ea3f20a), [`fc024e3`](https://github.com/LTplus-AG/ifc-lite/commit/fc024e387d27b7ab21e5e6397a97976fafd46726), [`036f227`](https://github.com/LTplus-AG/ifc-lite/commit/036f227605f10d686c8300b1fb5bd95db350df0a), [`9aa09ce`](https://github.com/LTplus-AG/ifc-lite/commit/9aa09cedcea3b146e7b91922bf07603d440e0f5c), [`982e622`](https://github.com/LTplus-AG/ifc-lite/commit/982e6223df02269a76582e6a4b81c665dad2532a), [`8f8fe3b`](https://github.com/LTplus-AG/ifc-lite/commit/8f8fe3b126f25201ebfd338f355eb3787e7ad908), [`6ea7f47`](https://github.com/LTplus-AG/ifc-lite/commit/6ea7f4708d18cd0e92a732860c98d4b68de63284), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`3f681d9`](https://github.com/LTplus-AG/ifc-lite/commit/3f681d952dc2bae1dc715210354cf2705b1edac0), [`08b2a8e`](https://github.com/LTplus-AG/ifc-lite/commit/08b2a8e4874398884e6a1cf0cb2834c6b2cbc999), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3), [`0974706`](https://github.com/LTplus-AG/ifc-lite/commit/097470699749b6ebe6494ec280a59eb5882874e2), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`b4899b0`](https://github.com/LTplus-AG/ifc-lite/commit/b4899b017f037ad629ee2b8a5fa34cdf56e8af72), [`91337ca`](https://github.com/LTplus-AG/ifc-lite/commit/91337cad6306d88b7ad1256b0f637039a19e9573), [`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2), [`5d3e14f`](https://github.com/LTplus-AG/ifc-lite/commit/5d3e14febefe47f9967efdbb130a6a236c64110f), [`06c45b2`](https://github.com/LTplus-AG/ifc-lite/commit/06c45b21a478f62c5ea8c89a0a8dd0c09fc43e69), [`c61932d`](https://github.com/LTplus-AG/ifc-lite/commit/c61932d4a9d85efe1b0f817a5274a115f0571ee3), [`ee2b091`](https://github.com/LTplus-AG/ifc-lite/commit/ee2b0918c7b82be6c36f49f70dee346e0fe85aad), [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849), [`7d33d8c`](https://github.com/LTplus-AG/ifc-lite/commit/7d33d8cd6917c6a0df5d1b3e6aca741e554c8ba7), [`0e2f612`](https://github.com/LTplus-AG/ifc-lite/commit/0e2f612fe205f08ab10314abd95f0319dba2cba5), [`351ea6d`](https://github.com/LTplus-AG/ifc-lite/commit/351ea6d2de55c1121dcced1e6c36b22888707f66), [`a11f9c6`](https://github.com/LTplus-AG/ifc-lite/commit/a11f9c6cbbff770b19edc013c67e1816517aebcb), [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9), [`e8dce32`](https://github.com/LTplus-AG/ifc-lite/commit/e8dce320229c9e70bd54d8d627982f864ff54431), [`155404e`](https://github.com/LTplus-AG/ifc-lite/commit/155404e8d9aff9be723f8e74612aded08018ab49), [`eec7de9`](https://github.com/LTplus-AG/ifc-lite/commit/eec7de970a21a12ef4d09eaed382f45f7210772a), [`90163b6`](https://github.com/LTplus-AG/ifc-lite/commit/90163b66a472635d8ee314db4cd430fde0eb324a), [`0256886`](https://github.com/LTplus-AG/ifc-lite/commit/0256886c10ec0a1dd81eded6f8e6f57914727d68), [`8b7e292`](https://github.com/LTplus-AG/ifc-lite/commit/8b7e29257c2ab04d7831751c2d998ad73f52b1a7), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`42f66fb`](https://github.com/LTplus-AG/ifc-lite/commit/42f66fb3a0b10786445ab1714c0b2a2d9ea3f20a), [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`f95a559`](https://github.com/LTplus-AG/ifc-lite/commit/f95a559719c9131cc6ae69ee880b46caf585538f), [`fd30c8f`](https://github.com/LTplus-AG/ifc-lite/commit/fd30c8fac106ad06bae5869169377165ebfc8216), [`885055e`](https://github.com/LTplus-AG/ifc-lite/commit/885055e09aebde8bf62a6c0cf98e9efb85b6980f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`59b0c5c`](https://github.com/LTplus-AG/ifc-lite/commit/59b0c5c82c66878caed7dde3330f2e274bbf1811), [`693f991`](https://github.com/LTplus-AG/ifc-lite/commit/693f99104df0e7237531f986e1a3c5b015fe49d9), [`62f3961`](https://github.com/LTplus-AG/ifc-lite/commit/62f3961f6680361bf948a00748ce21b2dbef9cb6), [`25a8f4c`](https://github.com/LTplus-AG/ifc-lite/commit/25a8f4c7f4dd7633cf5b082ab77525c054022dcd), [`83c9f35`](https://github.com/LTplus-AG/ifc-lite/commit/83c9f3516acfe895c98cffd13f0f4410bc44b30b), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`7870162`](https://github.com/LTplus-AG/ifc-lite/commit/78701623e2f44677a6cb9e3b40072f90a75c74ab), [`97cb49c`](https://github.com/LTplus-AG/ifc-lite/commit/97cb49c1408e8661db35e914d1a71c2909f1a1dc), [`1ea1c40`](https://github.com/LTplus-AG/ifc-lite/commit/1ea1c4084c53dc941906ac7ed2d2debfa819787a), [`29a1648`](https://github.com/LTplus-AG/ifc-lite/commit/29a1648b3ea56a346012b65ab3b7e41ecd598e8f), [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f), [`7f55425`](https://github.com/LTplus-AG/ifc-lite/commit/7f554255ca96f812c9d65cf2507d46980fe604c6), [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`4b17e29`](https://github.com/LTplus-AG/ifc-lite/commit/4b17e29c730cb04a4012ed871139b70eb640f191), [`93b69a1`](https://github.com/LTplus-AG/ifc-lite/commit/93b69a18804887bd0f187847af1a39f612a96e4d), [`29e1088`](https://github.com/LTplus-AG/ifc-lite/commit/29e1088dda6777f7086bd122208ce7bda8db1d89), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`07318f2`](https://github.com/LTplus-AG/ifc-lite/commit/07318f213ad9362528b694e60cf6c058d5adf722), [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`caf0c30`](https://github.com/LTplus-AG/ifc-lite/commit/caf0c3077bf3b132fc60a6805eb849580d6fd5db), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`3eb0418`](https://github.com/LTplus-AG/ifc-lite/commit/3eb041838ce4a55e74dc50db212124be6458e421), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`be7fb60`](https://github.com/LTplus-AG/ifc-lite/commit/be7fb6006ce8be46436a69d6fa611d11043f03ed), [`2a08aeb`](https://github.com/LTplus-AG/ifc-lite/commit/2a08aeb4a1d903e565835d45f7d0bd359823f0a4), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`f43d101`](https://github.com/LTplus-AG/ifc-lite/commit/f43d101f55d5312bc8ab3b0483899d18e19d3500), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`9d07c95`](https://github.com/LTplus-AG/ifc-lite/commit/9d07c9521aa28827087d73959ba5087d974a6d19), [`2499fdb`](https://github.com/LTplus-AG/ifc-lite/commit/2499fdb249eeffea22fa01c2f0fb12defe812e4a), [`8570465`](https://github.com/LTplus-AG/ifc-lite/commit/8570465acd2f68ef9b6f6e180d86af4636f52454), [`fcad301`](https://github.com/LTplus-AG/ifc-lite/commit/fcad3010976b42d5de194d8018486c4d178d0ddf), [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7), [`5a40ad8`](https://github.com/LTplus-AG/ifc-lite/commit/5a40ad89723df2dca70248c5caaba6d402ffc762), [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb), [`85a7a14`](https://github.com/LTplus-AG/ifc-lite/commit/85a7a14f2d7dfba9373d57540bef570a3adac918), [`b3a9913`](https://github.com/LTplus-AG/ifc-lite/commit/b3a991363d5b5f79cec77901a1ff870635214a95), [`c1a4ede`](https://github.com/LTplus-AG/ifc-lite/commit/c1a4ede360aeab837709b9731940092e1c42d962), [`778bc74`](https://github.com/LTplus-AG/ifc-lite/commit/778bc74ce22572346ed54e3891bb2ad0689e7774), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`16514f2`](https://github.com/LTplus-AG/ifc-lite/commit/16514f2b3046f7b3a4900eea0db1ac47d82ff896), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`b13a060`](https://github.com/LTplus-AG/ifc-lite/commit/b13a0603dbdca1b660db0626b3ffaed6b57a1da5), [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7), [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59), [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657), [`f4d37ab`](https://github.com/LTplus-AG/ifc-lite/commit/f4d37abcd7c4fa6f41c82daf81f8f62eb8fd4ae0), [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa), [`3474bb6`](https://github.com/LTplus-AG/ifc-lite/commit/3474bb6e8be907d6bd1fa58652addf5728bfdee7), [`a18cb4d`](https://github.com/LTplus-AG/ifc-lite/commit/a18cb4d77b73478de0918a0466f6c93116a3f4c5), [`faf3084`](https://github.com/LTplus-AG/ifc-lite/commit/faf3084dbd0f40a0dafa49bb06c55f8c1be40a7f), [`5a8dd4e`](https://github.com/LTplus-AG/ifc-lite/commit/5a8dd4e9cbe8ca1f3f7fc4c78a0badc84e8d75d3), [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af), [`2ea1c5d`](https://github.com/LTplus-AG/ifc-lite/commit/2ea1c5d9c708b5fcbd065e938d72769df3e3483a), [`ffa9be8`](https://github.com/LTplus-AG/ifc-lite/commit/ffa9be8e4164ef0d2e54806ff2a923e0fe52cef9), [`3474bb6`](https://github.com/LTplus-AG/ifc-lite/commit/3474bb6e8be907d6bd1fa58652addf5728bfdee7), [`ed524ea`](https://github.com/LTplus-AG/ifc-lite/commit/ed524ea7e7efe8e22099b82677f580a3bcc1bb51), [`cba05ef`](https://github.com/LTplus-AG/ifc-lite/commit/cba05ef735316ee8415610d520a76ea4873f2b3d), [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`fe3070c`](https://github.com/LTplus-AG/ifc-lite/commit/fe3070cfb18853dd857554615160806a607dbae2), [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9), [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849), [`c373aef`](https://github.com/LTplus-AG/ifc-lite/commit/c373aef5680a2fafc8b270c0040ed97aeeaa5838), [`99aabe5`](https://github.com/LTplus-AG/ifc-lite/commit/99aabe5204988f807b0447c7ffda05d1176b187a), [`295a243`](https://github.com/LTplus-AG/ifc-lite/commit/295a2439e533af87a838ee2f252d87da19755890), [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`f445a8e`](https://github.com/LTplus-AG/ifc-lite/commit/f445a8eb625428e0fb25dac938f7453b5f74e333), [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344), [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77), [`525cfba`](https://github.com/LTplus-AG/ifc-lite/commit/525cfba75d3e124d3dae51134cb43a87c258a8d9), [`3a6219b`](https://github.com/LTplus-AG/ifc-lite/commit/3a6219b5ce66df70f272e770b7cedf5041c91ad4)]:
  - @ifc-lite/ai@0.2.0
  - @ifc-lite/flow-nodes@0.7.0
  - @ifc-lite/create@5.0.0
  - @ifc-lite/mutations@3.2.0
  - @ifc-lite/cache@3.7.1
  - @ifc-lite/parser@9.3.0
  - @ifc-lite/sdk@9.1.0
  - @ifc-lite/geometry@7.8.0
  - @ifc-lite/ifcx@4.4.0
  - @ifc-lite/extensions@0.11.0
  - @ifc-lite/flow@0.6.0
  - @ifc-lite/export@4.10.0
  - @ifc-lite/ids@3.3.0
  - @ifc-lite/ids-authoring@0.2.0
  - @ifc-lite/rules@0.7.0
  - @ifc-lite/wasm@10.4.0
  - @ifc-lite/data@6.2.0
  - @ifc-lite/viewer-core@0.2.26

## 0.23.0

### Minor Changes

- [#6539](https://github.com/LTplus-AG/ifc-lite/pull/6539) [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic hosted placement between viewer, SDK and MCP. Refuse wall cuts that do not fit, overlap source or overlay openings, or have unreadable geometry; measure mapped opening bounds and undo complete MCP placements in one operation. Explicit unreadable placement axes and incomplete body/profile references are refused rather than replaced by default or partial bounds.

- [#6541](https://github.com/LTplus-AG/ifc-lite/pull/6541) [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb) Thanks [@louistrue](https://github.com/louistrue)! - Expose canonical atomic wall joins through SDK, sandbox and MCP. Protect hosted cuts at joined end faces and use shared compound recording to restore complete earlier overlay graphs in one undo.
  
  The SDK backend contract now requires `StoreBackendMethods.joinWalls`. Third-party backends must implement this method when upgrading.
  
  `joinWallsInStore` now refuses unreadable hosted opening geometry and cuts that would extend beyond either joined end face. These calls previously succeeded, so callers must handle the expanded runtime error contract when upgrading `@ifc-lite/create`.

### Patch Changes

- [#6618](https://github.com/LTplus-AG/ifc-lite/pull/6618) [`b13abd0`](https://github.com/LTplus-AG/ifc-lite/commit/b13abd0ef9f6419050f7a2496aa6874a02ef0276) Thanks [@louistrue](https://github.com/louistrue)! - Add portable Flow v2 local file slots and viewer-hosted session automation nodes for checks, retained report documents and PDF artifacts. Refuse missing automation services before headless execution.
- Updated dependencies [[`455ddc3`](https://github.com/LTplus-AG/ifc-lite/commit/455ddc3899ea6a5debce36543de5b8f009bb711f), [`1051a74`](https://github.com/LTplus-AG/ifc-lite/commit/1051a74edca83eb3e6104562a7a65e0e645ac45b), [`495591f`](https://github.com/LTplus-AG/ifc-lite/commit/495591f97d5c6328bf122b1ed0940149f91d25f8), [`9eeefec`](https://github.com/LTplus-AG/ifc-lite/commit/9eeefec2d62444f6fbb61c7f5ea1a42713e76fe3), [`ff2d452`](https://github.com/LTplus-AG/ifc-lite/commit/ff2d452d8a85a1306fc984dc7b8283c48dd706fc), [`b0617b5`](https://github.com/LTplus-AG/ifc-lite/commit/b0617b5306f4562b2a635ae2f6325297e51d55d3), [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`b13abd0`](https://github.com/LTplus-AG/ifc-lite/commit/b13abd0ef9f6419050f7a2496aa6874a02ef0276), [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb), [`c380322`](https://github.com/LTplus-AG/ifc-lite/commit/c3803226a6a6b11fd23e1472ae5f54d7c4ebc083), [`6dace7b`](https://github.com/LTplus-AG/ifc-lite/commit/6dace7b05927505e9a9529674c635a505ce0c887), [`7780cb0`](https://github.com/LTplus-AG/ifc-lite/commit/7780cb05878c574ebd2a9f631ca6757233e845d3), [`6acbc17`](https://github.com/LTplus-AG/ifc-lite/commit/6acbc17f88aa58baf5d8f258582b41fc4b6ca094), [`4a9e7ad`](https://github.com/LTplus-AG/ifc-lite/commit/4a9e7ad337bafc495aa02be9e46a6ef130b9a075), [`ba5b8c0`](https://github.com/LTplus-AG/ifc-lite/commit/ba5b8c0de4cf957001cae181b4e1201ce5c86136), [`20c9c90`](https://github.com/LTplus-AG/ifc-lite/commit/20c9c90a658d6d62a544c72ef39e28de2baeac34), [`455ddc3`](https://github.com/LTplus-AG/ifc-lite/commit/455ddc3899ea6a5debce36543de5b8f009bb711f), [`7dda95f`](https://github.com/LTplus-AG/ifc-lite/commit/7dda95f8b39222dc25479c0037b3b806fce24cbb), [`ea8af2c`](https://github.com/LTplus-AG/ifc-lite/commit/ea8af2cefcc4074b2ffd133eddb22f03e34a2a87), [`e01487f`](https://github.com/LTplus-AG/ifc-lite/commit/e01487ff2f40fa758b73b3ec9a6abba9f9ff646b), [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`d92c25d`](https://github.com/LTplus-AG/ifc-lite/commit/d92c25da46cc45ac65028ccb452dc3f1703f5615), [`9e2f15b`](https://github.com/LTplus-AG/ifc-lite/commit/9e2f15b9dd46403cc9b06bb882ee3f5c2b16f014), [`003f4ff`](https://github.com/LTplus-AG/ifc-lite/commit/003f4ff7fdc12ab92d601811792baa71b997a3ff), [`64c343b`](https://github.com/LTplus-AG/ifc-lite/commit/64c343bfea7de91b2a44a895f6302f3b1a7f70a7), [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0), [`2c6be4a`](https://github.com/LTplus-AG/ifc-lite/commit/2c6be4a52f513f174d8eae9bea4e77c7f00edea4), [`1b1ea38`](https://github.com/LTplus-AG/ifc-lite/commit/1b1ea389250d7f0437ae522f0bad893b2c362eed), [`a02add5`](https://github.com/LTplus-AG/ifc-lite/commit/a02add592587ce018ecbfbdda3a08245f7664ff1), [`e3b5f98`](https://github.com/LTplus-AG/ifc-lite/commit/e3b5f98fd6dadb605fea49521eb290b9b5abc704), [`ec983d3`](https://github.com/LTplus-AG/ifc-lite/commit/ec983d378bfccc2b65fb636a76e321a2c9482aa4), [`9d09f9f`](https://github.com/LTplus-AG/ifc-lite/commit/9d09f9fafb8100f995574d2629c7d1f466125225)]:
  - @ifc-lite/create@4.0.0
  - @ifc-lite/geometry@7.7.0
  - @ifc-lite/sdk@9.0.0
  - @ifc-lite/flow@0.5.0
  - @ifc-lite/flow-nodes@0.6.0
  - @ifc-lite/mutations@3.1.0
  - @ifc-lite/export@4.9.0
  - @ifc-lite/parser@9.2.0
  - @ifc-lite/ids@3.2.0
  - @ifc-lite/rules@0.6.0
  - @ifc-lite/clash@2.4.4
  - @ifc-lite/collab@0.10.0
  - @ifc-lite/viewer-core@0.2.25

## 0.22.1

### Patch Changes

- [#6237](https://github.com/LTplus-AG/ifc-lite/pull/6237) [`632d6f1`](https://github.com/LTplus-AG/ifc-lite/commit/632d6f1195453b76cc29c4ca3a0f1a7e743bd653) Thanks [@louistrue](https://github.com/louistrue)! - Author openings and wall-hosted doors and windows into a loaded model. `@ifc-lite/create` adds `addOpeningToStore` (an `IfcOpeningElement` plus `IfcRelVoidsElement` cut into an existing `IfcWall` or `IfcSlab`, relative to the host's placement, with the cut depth taken from the host's Body thickness by default), `addHostedDoorToStore` and `addHostedWindowToStore` (the opening plus an `IfcDoor` or `IfcWindow` placed in it and linked by `IfcRelFillsElement`), and `resolveHostAnchor`, which reads the host's placement, storey and body bounds from the file and the mutation overlay. Scripts reach them as `bim.store.addOpening`, `bim.store.addHostedDoor` and `bim.store.addHostedWindow` in the SDK, the CLI, the viewer and the sandbox. MCP throws for these, as it does for the other builders. The exported file meshes with the void cut into the host wall.

- [#6243](https://github.com/LTplus-AG/ifc-lite/pull/6243) [`fe7f513`](https://github.com/LTplus-AG/ifc-lite/commit/fe7f5130cb1d1d84a694b98f11b734d9ed74e28e) Thanks [@louistrue](https://github.com/louistrue)! - Author type objects and materials into a loaded model.
  
  `@ifc-lite/create` adds:
  - `addElementTypeToStore`: any `IfcElementType` subtype, with its attribute layout and enumeration values read from the model's schema, so IFC2X3, IFC4 and IFC4X3 each get a valid record.
  - `assignTypeInStore`: `IfcRelDefinesByType`. It extends the type's relationship and moves an occurrence off a previous type.
  - `addMaterialToStore`, `addMaterialLayerSetToStore` and `addMaterialLayerSetUsageToStore`: layer thicknesses and offsets are given in metres and converted to the model's length unit.
  - `assignMaterialInStore`: `IfcRelAssociatesMaterial`. It replaces an object's previous association.
  - `resolveAuthoringAnchor`, `readRelatedLists`, `liveEntityType` and `liveEntityConforms` (whether a live entity is of a schema class or SELECT).
  
  Scripts reach them as `bim.store.addElementType`, `assignType`, `addMaterial`, `addMaterialLayerSet`, `addMaterialLayerSetUsage` and `assignMaterial`. A wall given a layer set usage this way exports, parses back with its layers, and meshes as one slice per layer.
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`7020f24`](https://github.com/LTplus-AG/ifc-lite/commit/7020f24b86d9d06ef59791214ee2658b2d1721d0), [`f8303f2`](https://github.com/LTplus-AG/ifc-lite/commit/f8303f2ef22706718b616a20b4c04d22c86d5e4d), [`48e64d4`](https://github.com/LTplus-AG/ifc-lite/commit/48e64d44d418c913860c21e457d9053690ebd66c), [`46efab7`](https://github.com/LTplus-AG/ifc-lite/commit/46efab72317a6f9603f236f6f4784e1c7bdb6be4), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`e89d58b`](https://github.com/LTplus-AG/ifc-lite/commit/e89d58b3ba5ae6f8a94fff72c488904d334782ae), [`28ae5b0`](https://github.com/LTplus-AG/ifc-lite/commit/28ae5b0bf1ce37fd592651113f3e765caa980291), [`bffa875`](https://github.com/LTplus-AG/ifc-lite/commit/bffa875a07ed2b4e3e61e12bc25966278f346d6a), [`7b2f0f9`](https://github.com/LTplus-AG/ifc-lite/commit/7b2f0f9d8bf403bb5e7728498282e7565127b249), [`cd11f20`](https://github.com/LTplus-AG/ifc-lite/commit/cd11f203e11701ce8a9d0364baa4255b71a2fd0e), [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb), [`8ac81f7`](https://github.com/LTplus-AG/ifc-lite/commit/8ac81f7346ac346d2b8279b44df72a1679d105f3), [`84cd157`](https://github.com/LTplus-AG/ifc-lite/commit/84cd157d5afe30572481bd3c2b96a57c92dbbe19), [`438f9f8`](https://github.com/LTplus-AG/ifc-lite/commit/438f9f89c86ee8d36fc51aa6affa1c400d0657b4), [`64fc00a`](https://github.com/LTplus-AG/ifc-lite/commit/64fc00a700124a9a2ee73a778110704fe49ca36a), [`333e3fe`](https://github.com/LTplus-AG/ifc-lite/commit/333e3fe665ab284c7bcd8219916156f3d57d16c5), [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21), [`632d6f1`](https://github.com/LTplus-AG/ifc-lite/commit/632d6f1195453b76cc29c4ca3a0f1a7e743bd653), [`fe7f513`](https://github.com/LTplus-AG/ifc-lite/commit/fe7f5130cb1d1d84a694b98f11b734d9ed74e28e), [`96feb08`](https://github.com/LTplus-AG/ifc-lite/commit/96feb088320809beb4f4b8b572f67d9099050dd3), [`1edec99`](https://github.com/LTplus-AG/ifc-lite/commit/1edec99fb723acf61863cb6cf30d480dcb69786f), [`e45167d`](https://github.com/LTplus-AG/ifc-lite/commit/e45167dc7c70e1f24c5386da8e7d51834e352db3), [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b), [`c34a4b3`](https://github.com/LTplus-AG/ifc-lite/commit/c34a4b32795eaeaa76e35e5b26c6140b05c230c2), [`09c1970`](https://github.com/LTplus-AG/ifc-lite/commit/09c19701c4373bdda931b52d86fb4c910cfc6e2e), [`a52b5b6`](https://github.com/LTplus-AG/ifc-lite/commit/a52b5b6d7da9a4184e9d4a7d80cdebd16f457161), [`9d1ce44`](https://github.com/LTplus-AG/ifc-lite/commit/9d1ce44abc9e3fdf6a0998c4533e6ed3121a35c4), [`b2562e8`](https://github.com/LTplus-AG/ifc-lite/commit/b2562e85da9e0229fa0c2f24acf5f72c0e7adf41), [`0476281`](https://github.com/LTplus-AG/ifc-lite/commit/0476281b0476ec65564e65b6fc7cfe729a3982bb), [`71b74cf`](https://github.com/LTplus-AG/ifc-lite/commit/71b74cfdbe9f60a8df3ebb728b264dbac2416fd5), [`17bbdf2`](https://github.com/LTplus-AG/ifc-lite/commit/17bbdf29a624072119c22cc1a50538f9edef5ad5), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`72b6b77`](https://github.com/LTplus-AG/ifc-lite/commit/72b6b77e3ef810c5ea9d22b9e9df178e749094c3), [`3f38367`](https://github.com/LTplus-AG/ifc-lite/commit/3f383676a094ad28724b4fd789e240740a865d64), [`6ea079d`](https://github.com/LTplus-AG/ifc-lite/commit/6ea079d943f6bc95fb8316a100bef1f3eac7d472), [`1eb821b`](https://github.com/LTplus-AG/ifc-lite/commit/1eb821b9e6223fdf0243d3ad3dd7e0ca14e84e13), [`b8b8c8f`](https://github.com/LTplus-AG/ifc-lite/commit/b8b8c8fd231df458c1a1af411c98c6d8ee316b77), [`0f52c72`](https://github.com/LTplus-AG/ifc-lite/commit/0f52c72f1ff739ba9f8dc061e45223e9a1307761), [`236b076`](https://github.com/LTplus-AG/ifc-lite/commit/236b076ca7ee967691380335b4637a5be3c61562), [`5eff834`](https://github.com/LTplus-AG/ifc-lite/commit/5eff8349cc35129549327273d938bc49e405bf53), [`eb09636`](https://github.com/LTplus-AG/ifc-lite/commit/eb096369e13edcbb933c989ab87372d5062e975b), [`9828849`](https://github.com/LTplus-AG/ifc-lite/commit/9828849515862f0649f31a6433a5870e77249709), [`36fcb46`](https://github.com/LTplus-AG/ifc-lite/commit/36fcb4614d66a4d2fc57ae0efdcb7c8edba4d3d1), [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199), [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180), [`efc652c`](https://github.com/LTplus-AG/ifc-lite/commit/efc652c475f71b0d884d5c746b3156516618d1e3), [`c94feac`](https://github.com/LTplus-AG/ifc-lite/commit/c94feacf6684a27b99876cc48f1e569bc98d09d2), [`0943da2`](https://github.com/LTplus-AG/ifc-lite/commit/0943da2a068efd24847cdb1282a4c55f766563e4)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/create@3.2.0
  - @ifc-lite/export@4.8.0
  - @ifc-lite/collab@0.9.2
  - @ifc-lite/parser@9.1.0
  - @ifc-lite/mutations@3.0.0
  - @ifc-lite/clash@2.4.3
  - @ifc-lite/rules@0.5.0
  - @ifc-lite/sdk@8.0.0
  - @ifc-lite/geometry@7.6.0
  - @ifc-lite/cache@3.7.0
  - @ifc-lite/ifcx@4.3.0
  - @ifc-lite/query@2.5.2
  - @ifc-lite/ids@3.1.0
  - @ifc-lite/extensions@0.10.1
  - @ifc-lite/encoding@2.3.0
  - @ifc-lite/flow-nodes@0.5.1
  - @ifc-lite/viewer-core@0.2.24
  - @ifc-lite/flow@0.4.1

## 0.22.0

### Minor Changes

- [#5935](https://github.com/LTplus-AG/ifc-lite/pull/5935) [`dff671e`](https://github.com/LTplus-AG/ifc-lite/commit/dff671efe29d9bbc4a1f455fc6b0526d85fb461b) Thanks [@louistrue](https://github.com/louistrue)! - Add OpenCDE Documents API flow nodes and `model.openFromSource` ([#5634](https://github.com/LTplus-AG/ifc-lite/issues/5634), [#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phase 3.4).
  
  `@ifc-lite/flow-nodes` gains `documents.queryVersions` (polls `POST /document-versions` with the previous ETag; outputs a versions table, the new ETag and `changed`, which is `false` on a 304), `documents.download` (downloads a version's file as base64 with its name, size and content type) and `model.openFromSource` (opens downloaded bytes as a model through the new optional `FlowHost.openModel`, gated by the `openModel` backend feature). Every Documents API request goes through `coreNetworkRequest` with the graph's `network.fetch:<host>` grants; the bearer token param takes `{{secret:NAME}}`. `model.select` and `model.byType` gain an optional `modelId` input, so a read can be wired to run after, and on, an opened model.
  
  `@ifc-lite/sandbox`: `coreNetworkRequest` accepts `responseType: 'bytes'` and then returns the capped body as `NetworkResponse.bytes`, unmangled by a text decode. A new `allowNotModified: true` option returns a 304 Not Modified as a response; without it a 304 is still refused like every other 3xx, so existing `http.request` and `bim.network.fetch` behaviour is unchanged.
  
  `ifc-lite flow run` (`@ifc-lite/cli`) and MCP's `run_flow` (`@ifc-lite/mcp`) implement `openModel` with their own loaders: the opened model becomes the one the rest of the run (and the CLI's `--out`) works on, and MCP registers it for later tool calls. The viewer loads it through `addModel`, the same path as a dropped file.

### Patch Changes

- Updated dependencies [[`a51dd3d`](https://github.com/LTplus-AG/ifc-lite/commit/a51dd3de40b0921f552d0c4a8ba8b9195511d114), [`f64353f`](https://github.com/LTplus-AG/ifc-lite/commit/f64353f10fb643a664a9f3f485ef009b1d2622f8), [`66f3d7e`](https://github.com/LTplus-AG/ifc-lite/commit/66f3d7eb085e77a27e4a0bae096daa70b43620c9), [`dff671e`](https://github.com/LTplus-AG/ifc-lite/commit/dff671efe29d9bbc4a1f455fc6b0526d85fb461b), [`f34299c`](https://github.com/LTplus-AG/ifc-lite/commit/f34299ca63a368dbaa68ad911f628eabb49dbcde), [`96b0404`](https://github.com/LTplus-AG/ifc-lite/commit/96b04045f0f3708a453ed18f23c54a1a0745ed42), [`43f40a1`](https://github.com/LTplus-AG/ifc-lite/commit/43f40a12c9bad0cc3515819b204a9b41339367dc), [`d85e898`](https://github.com/LTplus-AG/ifc-lite/commit/d85e8980fcebe59a2b6886b117056790023cb81b)]:
  - @ifc-lite/flow-nodes@0.5.0
  - @ifc-lite/bcf@5.0.0
  - @ifc-lite/mutations@2.8.0
  - @ifc-lite/create@3.1.0
  - @ifc-lite/export@4.7.4
  - @ifc-lite/clash@2.4.2
  - @ifc-lite/sdk@7.1.3
  - @ifc-lite/rules@0.4.1

## 0.21.0

### Minor Changes

- [#5446](https://github.com/LTplus-AG/ifc-lite/pull/5446) [`e40213f`](https://github.com/LTplus-AG/ifc-lite/commit/e40213f0806bf40fcbd1a93bce68fb7ad791bcef) Thanks [@louistrue](https://github.com/louistrue)! - Add outbound network requests and environment secrets to flow graphs ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phases 3.3/3.5), deny-by-default throughout.
  
  `@ifc-lite/extensions` gains a `secret` capability scope: `secret.read:<NAME>` grants a graph read access to one named env var, with a strict exact-match target (`[A-Z][A-Z0-9_]*`, no glob, no universal wildcard) — the one capability target grammar stricter than the general pattern grammar.
  
  `@ifc-lite/sandbox` gains `bim.network.fetch`, gated by a new `network` permission (off by default) plus an exact-host allow-list re-checked on every call against the running graph's actual `network.fetch:<host>` grants. Requests are restricted to `https:`, matched against `new URL(url).hostname` (never the raw URL string, so userinfo/suffix spoofing is rejected by construction), refuse every redirect, cap the response body mid-stream, enforce a combined timeout/abort signal, and strip `Host`/`Cookie`/hop-by-hop headers. The core request logic (`network-request.ts`) is the single implementation shared by the sandbox bridge and the new `HttpRequest` flow node.
  
  `@ifc-lite/flow-nodes` gains the `http.request` node and a `secrets.ts` module: a node param may reference `{{secret:NAME}}`, validated against the graph's declared `secret.read:<NAME>` capabilities and the real environment BEFORE a run starts (an undeclared or unset reference is a validation error, never a silently empty string), then substituted into a throwaway copy of the document. Every resolved secret at least 6 characters long is redacted (`<secret:NAME>`) from run logs, node outputs, and errors — applied at the outer boundary, so a secret that comes back inside a fetched response body is still caught.
  
  Secrets resolve from `process.env` ONLY in `ifc-lite flow run` (`@ifc-lite/cli`) and MCP's `run_flow` (`@ifc-lite/mcp`), which now also redact their `--json`/tool-result output. The viewer's `HostFeatures.secrets` stays always-empty (the browser has no `process.env`), so a graph referencing a secret is reported `unavailable` before it runs, not mid-run; `HostFeatures.network` is `true` there too, so `http.request` runs subject to the browser's own CORS enforcement, surfacing a blocked cross-origin request as an explicit CORS-likely error rather than a silent empty result.
  
  `@ifc-lite/flow` now owns the `{{secret:NAME}}` grammar (`referencedSecrets`, `replaceSecretRefs`), and `checkAvailability` reports a node whose params reference a secret the host lacks as `unavailable`, so `flow validate` no longer calls such a graph runnable.

- [#5934](https://github.com/LTplus-AG/ifc-lite/pull/5934) [`356e151`](https://github.com/LTplus-AG/ifc-lite/commit/356e151813f37be4ceaf8699251be09c1149ffca) Thanks [@louistrue](https://github.com/louistrue)! - `entity_create` accepts an optional `global_id`, the MCP counterpart of the `GlobalId` the in-store builders and `bim.store.add*` take. It is validated as a 22-character IFC GUID, applies to IfcRoot subtypes only (written to attribute 0), and a GlobalId already carried by an entity in the model (parsed or created this session) is refused with `INVALID_INPUT` instead of authoring a duplicate.

### Patch Changes

- [#5945](https://github.com/LTplus-AG/ifc-lite/pull/5945) [`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/data` builds for the browser again. 5.3.0 exported `readPackageVersion` and `UNKNOWN_VERSION` from the package root with a static `node:fs` import, so every Vite app that bundles `@ifc-lite/data` failed its production build on `"readFileSync" is not exported by "__vite-browser-external"` ([#5767](https://github.com/LTplus-AG/ifc-lite/issues/5767)). Both now live on a Node-only subpath, `@ifc-lite/data/node`, and are no longer exported from the root (breaking: import them from `@ifc-lite/data/node`). `@ifc-lite/cli` and `@ifc-lite/mcp` import from there. A test bundles the package root for the browser and fails on any Node builtin reaching it.
- Updated dependencies [[`ca5ff8d`](https://github.com/LTplus-AG/ifc-lite/commit/ca5ff8d98979cbcadd1644e32ddad4990d178eb4), [`7fae2b8`](https://github.com/LTplus-AG/ifc-lite/commit/7fae2b8b2d6264a90af3235d95e0a4f6c257b9d7), [`bf32c6a`](https://github.com/LTplus-AG/ifc-lite/commit/bf32c6a128d9ce1c8d9d2a0efcfe7f8754c3d01c), [`d376d2c`](https://github.com/LTplus-AG/ifc-lite/commit/d376d2c02ff35ea25efca5983626fa0b8073bc90), [`f947f8e`](https://github.com/LTplus-AG/ifc-lite/commit/f947f8e92e23535fe4e6ba21c2ebd2a854540ce5), [`e095908`](https://github.com/LTplus-AG/ifc-lite/commit/e0959083fa58854ce536c0a68d7b0c52f824f5ef), [`d83d9fe`](https://github.com/LTplus-AG/ifc-lite/commit/d83d9fe4138e0d6ae64a3ed439c8a5c9a280878a), [`91b1340`](https://github.com/LTplus-AG/ifc-lite/commit/91b1340bbba42abc42d9842169e422b540aa96eb), [`dcdc8df`](https://github.com/LTplus-AG/ifc-lite/commit/dcdc8dff3ea9e0588ffcce802b0f3ec781082f2e), [`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`e6ebbef`](https://github.com/LTplus-AG/ifc-lite/commit/e6ebbefde52670adbdb0c35bc19baed0453ca42f), [`e40213f`](https://github.com/LTplus-AG/ifc-lite/commit/e40213f0806bf40fcbd1a93bce68fb7ad791bcef), [`a2e5d2d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e5d2d9aa578efeb6d3becdc94335650b89f67d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9), [`42b3f21`](https://github.com/LTplus-AG/ifc-lite/commit/42b3f214290d6c7d5fb27f697ec8451b323aabd4), [`a0e1bfe`](https://github.com/LTplus-AG/ifc-lite/commit/a0e1bfe567e3a892287faa8ee3e1b3610b59511d), [`11478f7`](https://github.com/LTplus-AG/ifc-lite/commit/11478f7b7e3b530a6111874bb233fada1a36d785), [`ddebcd9`](https://github.com/LTplus-AG/ifc-lite/commit/ddebcd91b999d6304e19358f90d142cd439a420a), [`cddb321`](https://github.com/LTplus-AG/ifc-lite/commit/cddb32122c9d628b635910158a06fa5a94c0071a), [`4c7bd47`](https://github.com/LTplus-AG/ifc-lite/commit/4c7bd47e5e8c9bf62d88af6260cc6384a77e0cdf), [`a3dfacb`](https://github.com/LTplus-AG/ifc-lite/commit/a3dfacb2862d1db09267ebe52707193630c35ff7)]:
  - @ifc-lite/flow-nodes@0.4.0
  - @ifc-lite/bcf@4.2.1
  - @ifc-lite/clash@2.4.1
  - @ifc-lite/create@3.0.0
  - @ifc-lite/data@6.0.0
  - @ifc-lite/parser@9.0.0
  - @ifc-lite/rules@0.4.0
  - @ifc-lite/export@4.7.3
  - @ifc-lite/extensions@0.10.0
  - @ifc-lite/flow@0.4.0
  - @ifc-lite/ids@3.0.3
  - @ifc-lite/mutations@2.7.1
  - @ifc-lite/sdk@7.1.2
  - @ifc-lite/viewer-core@0.2.23
  - @ifc-lite/cache@3.6.1
  - @ifc-lite/collab@0.9.1
  - @ifc-lite/geometry@7.5.2
  - @ifc-lite/ifcx@4.2.1
  - @ifc-lite/query@2.5.1

## 0.20.2

### Patch Changes

- [#5586](https://github.com/LTplus-AG/ifc-lite/pull/5586) [`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398) Thanks [@louistrue](https://github.com/louistrue)! - The MCP server reports the version you can actually install. `VERSION` was the literal `'0.1.0'`, so `--version`, `--help` and the `serverInfo` block of every MCP `initialize` handshake announced 0.1.0 while the package was at 0.19.0 — in the one field a client UI puts in front of an operator.
  
  The CLI had already paid for this exact mistake (a hard-coded `'0.4.0'` that `--version` still reported at 0.22.0) and fixed it with a `readCliVersion` helper. Rather than copy that helper into a second package, it moves to `@ifc-lite/data` as `readPackageVersion`, which both already depend on, so the two shipped servers cannot drift apart on how they answer `--version`. Its behaviour is unchanged: a broken install reports `0.0.0-unknown` on stderr rather than inventing a plausible number.
- Updated dependencies [[`90221d2`](https://github.com/LTplus-AG/ifc-lite/commit/90221d2f2928e8580050ddf9c26b5165f26af183), [`e682e6d`](https://github.com/LTplus-AG/ifc-lite/commit/e682e6da5f939aeca5940a65dd1cd338955e9c0f), [`e48f59b`](https://github.com/LTplus-AG/ifc-lite/commit/e48f59b0cadf092335a84ce85b4d970e653b7d2c), [`1909a6a`](https://github.com/LTplus-AG/ifc-lite/commit/1909a6ac6b9934c8793b6e6be8f80dfece3fd44e), [`0d25941`](https://github.com/LTplus-AG/ifc-lite/commit/0d25941ceadd2d5842bcd8a3d15fc21793ecfc63), [`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398)]:
  - @ifc-lite/export@4.7.2
  - @ifc-lite/clash@2.4.0
  - @ifc-lite/create@2.9.2
  - @ifc-lite/extensions@0.9.0
  - @ifc-lite/sdk@7.1.1
  - @ifc-lite/data@5.3.0
  - @ifc-lite/flow-nodes@0.3.1
  - @ifc-lite/ids@3.0.2
  - @ifc-lite/rules@0.3.2

## 0.20.1

### Patch Changes

- [#5574](https://github.com/LTplus-AG/ifc-lite/pull/5574) [`4d19160`](https://github.com/LTplus-AG/ifc-lite/commit/4d19160676b6c9b1cb3e2d5b183486aa5c0e5450) Thanks [@louistrue](https://github.com/louistrue)! - Make model_audit score effective session entities and edited identity and names.

- [#5556](https://github.com/LTplus-AG/ifc-lite/pull/5556) [`8cf2887`](https://github.com/LTplus-AG/ifc-lite/commit/8cf288755fdf9c0c5ceefd48913b2686b84f27e7) Thanks [@louistrue](https://github.com/louistrue)! - MCP model_diff now counts created entities in authored-key collisions and follows queued retypes through the shared effective-entity iterator.
- Updated dependencies [[`2bae848`](https://github.com/LTplus-AG/ifc-lite/commit/2bae8482ffc606951ebb3626ba1910ea15630395), [`223f4d7`](https://github.com/LTplus-AG/ifc-lite/commit/223f4d71f26d074ba949f77031dc24f559da34ca), [`0576221`](https://github.com/LTplus-AG/ifc-lite/commit/0576221cbd57276bce8da8d709045e2ae398a0df), [`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0), [`579b759`](https://github.com/LTplus-AG/ifc-lite/commit/579b7590bfe79cad5689cc89ab8082f95b5d6ea3)]:
  - @ifc-lite/export@4.7.1
  - @ifc-lite/clash@2.3.3
  - @ifc-lite/data@5.2.0
  - @ifc-lite/create@2.9.1
  - @ifc-lite/parser@8.2.0
  - @ifc-lite/ids@3.0.1
  - @ifc-lite/rules@0.3.1

## 0.20.0

### Minor Changes

- [#5359](https://github.com/LTplus-AG/ifc-lite/pull/5359) [`94324e2`](https://github.com/LTplus-AG/ifc-lite/commit/94324e2a69a6cf41cf23488ccdc56b2b7d2c069f) Thanks [@louistrue](https://github.com/louistrue)! - Add `describe_flow` and `run_flow` MCP tools ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) Phase 4.3): agents can now discover and execute a `.flow.json` graph headlessly through MCP, exactly as `ifc-lite flow run` does. `describe_flow` returns a graph's declared inputs/outputs with types and registry-aware wiring diagnostics (`validateFlowWiring`, not just the registry-free `parseFlowDocument`) without throwing on an invalid graph. `run_flow` executes a graph against a loaded model, rejects `inputs` keys naming no declared parameter, and reports the run status plus a summary of tracked writes. `@ifc-lite/flow` gains `describeFlowIO`, `resolveDeclaredParam`, `unknownInputKeys`, and `declaredInputKeys` — the introspection/input-validation helpers now shared between `@ifc-lite/cli`'s `flow` command and the new MCP tools, so the two callers cannot independently drift on what counts as a declared parameter.

- [#5288](https://github.com/LTplus-AG/ifc-lite/pull/5288) [`82fffa3`](https://github.com/LTplus-AG/ifc-lite/commit/82fffa36637e14c9457b631e3e9aa9599c410c5b) Thanks [@louistrue](https://github.com/louistrue)! - The MCP input validator now enforces `anyOf`, which it previously accepted in the schema type and documented as supported but never read, and its error names what each branch wanted. `entity_set_property`, `entity_delete_property`, `entity_set_attribute` and `entity_delete` use it to declare their existing `global_id`-or-`express_id` requirement, so a call missing both is rejected at validation instead of inside the handler. `required` is now also honoured on a schema that declares no `properties`, and treats a `null` value as missing (handlers read null and absent alike). An `anyOf` branch no longer matches on the strength of its own defaults. `oneOf`, documented but equally unimplemented and used by no schema, is removed from the doc comment and from the exported `JsonSchema` type (a type-surface removal, hence minor: a consumer reading `schema.oneOf` now sees `unknown`).
  
  `tools/list` does not publish a root-level `anyOf`: the Anthropic Messages API rejects a tool `input_schema` with a root `anyOf`/`oneOf`/`allOf`, failing the whole request, so the rule is stated in the `global_id`/`express_id` descriptions and enforced server-side. A call naming neither id (or only a null one) was already bound to fail in the handler; it now fails at validation, with the same `INVALID_INPUT` code. A `null` passed for a required field is now rejected.

- [#5377](https://github.com/LTplus-AG/ifc-lite/pull/5377) [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df) Thanks [@louistrue](https://github.com/louistrue)! - `run_flow` now provides the model's entity table to flow graphs, so `table.joinByKey`'s `tag` and `property` strategies run over MCP as they do in the viewer and `ifc-lite flow run`. `HeadlessLikeBackend.getOrCreateMutationView()` is public: it is the view `bim.mutate` writes through, and a join must read the same overlay.

### Patch Changes

- [#5546](https://github.com/LTplus-AG/ifc-lite/pull/5546) [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43) Thanks [@louistrue](https://github.com/louistrue)! - Add an effective entity type-count accessor and report queued retypes under their current class in MCP model summaries, audits, and diffs.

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

- [#5260](https://github.com/LTplus-AG/ifc-lite/pull/5260) [`7ac41e9`](https://github.com/LTplus-AG/ifc-lite/commit/7ac41e9c1899763be20d4f7fa501f8b9f955ec96) Thanks [@louistrue](https://github.com/louistrue)! - Route MCP GlobalId and spatial scans through the effective entity iterator.

- [#5276](https://github.com/LTplus-AG/ifc-lite/pull/5276) [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f) Thanks [@louistrue](https://github.com/louistrue)! - IDS validation of a live, edited model now validates the session's effective model instead of the file as parsed ([#5184](https://github.com/LTplus-AG/ifc-lite/issues/5184)). `createDataAccessor` takes an optional third `entityVisibility` argument (`EntityVisibilityView`). A `MutablePropertyView` satisfies it structurally, and so does a plain structured-clone snapshot. When it is supplied:
  
  - `getAllEntityIds()` and `getEntitiesByType()` enumerate through the shared `@ifc-lite/data` effective-entity accessor. A deleted entity is no longer counted, validated or reported. An entity created this session is validated under its class, and a retyped entity under its new class. `getEntitiesByType()` is the dominant path, because every specification whose applicability names an entity type resolves through it.
  - `getEntityType()` answers the same effective class. A created entity's authored attributes (Name, GlobalId, Description, …) are read from its creation payload, because it has no source bytes.
  
  Omitting the argument leaves the accessor answering for the parsed file, unchanged. Attribute and quantity edits are still not reflected. The MCP `ids_validate` tool now passes its model's mutation view.

- [#5264](https://github.com/LTplus-AG/ifc-lite/pull/5264) [`9f7dddb`](https://github.com/LTplus-AG/ifc-lite/commit/9f7dddb8ac649de09b271856ec3ba826fa034f56) Thanks [@louistrue](https://github.com/louistrue)! - Use effective entity enumeration for MCP typed and unfiltered queries.

- [#5462](https://github.com/LTplus-AG/ifc-lite/pull/5462) [`337aab4`](https://github.com/LTplus-AG/ifc-lite/commit/337aab4f4f7dbb37834502414eac69561ccae932) Thanks [@louistrue](https://github.com/louistrue)! - Honor history-free relationship endpoint edits in CLI and MCP reads.

- [#5303](https://github.com/LTplus-AG/ifc-lite/pull/5303) [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1) Thanks [@louistrue](https://github.com/louistrue)! - Fix `StoreEditor.removeEntity()` returning `false` and deleting nothing for a property or quantity atom the parser deferred out of `entityIndex.byId` (`deferPropertyAtomIndex: true`, the canonical example in the parsing guide), even though `StoreEditor.hasEntity()` reported that entity present. Callers that ignore the returned boolean silently kept the entity. The source-index membership test is now one shared predicate, `storeHasSourceEntity(store, expressId)` (new export), used by `StoreEditor`'s `addEntity`, `removeEntity` and `hasEntity` and by the CLI and MCP headless backends, so these checks can no longer disagree about whether an entity exists.

- [#5242](https://github.com/LTplus-AG/ifc-lite/pull/5242) [`a1a7f32`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7f32bc5ecb9a9aed9432c575afa5191791737) Thanks [@louistrue](https://github.com/louistrue)! - Resolve MCP viewer GlobalIds through the live mutation overlay.
- Updated dependencies [[`77f5e16`](https://github.com/LTplus-AG/ifc-lite/commit/77f5e16e939aac5d28301c56a29c04472aa90792), [`610c3a1`](https://github.com/LTplus-AG/ifc-lite/commit/610c3a1d60c76850c2d2cc839e176f97ec0e2ca6), [`35b8b23`](https://github.com/LTplus-AG/ifc-lite/commit/35b8b238821138d6c5bc94d3ad51abf832677a88), [`8d45322`](https://github.com/LTplus-AG/ifc-lite/commit/8d45322f544ba1c3a6352303dfb048cc5d3836a6), [`dec98a2`](https://github.com/LTplus-AG/ifc-lite/commit/dec98a2c97e03e70e8b78c55bb27e87b5b4013a6), [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`992f553`](https://github.com/LTplus-AG/ifc-lite/commit/992f55304ca0ec8ed5be3b4eabab429c68808a7e), [`bc22259`](https://github.com/LTplus-AG/ifc-lite/commit/bc222597e04bfa46d8fc331913615ec72d25bc64), [`32ac1f9`](https://github.com/LTplus-AG/ifc-lite/commit/32ac1f9846a5703c63ea859e5aeaf224f164db0c), [`0ddc31a`](https://github.com/LTplus-AG/ifc-lite/commit/0ddc31a0d4f321e4f4f43dd3e95572972c7937bb), [`45ddd91`](https://github.com/LTplus-AG/ifc-lite/commit/45ddd91d1cee1c261ca5f1b1d0087fb2e070690f), [`7bab13a`](https://github.com/LTplus-AG/ifc-lite/commit/7bab13af06b8d8778f6cdb513ad299e760e55074), [`809e2ba`](https://github.com/LTplus-AG/ifc-lite/commit/809e2baa4b796a91ea2a2dbd52ae29e7dd4ef5ff), [`d8f7c64`](https://github.com/LTplus-AG/ifc-lite/commit/d8f7c643703012c55a41a1e8224db6e21a0c66b3), [`e66c849`](https://github.com/LTplus-AG/ifc-lite/commit/e66c849b6a79de9691a1e70ee3b2b593c5327fa1), [`51cb84d`](https://github.com/LTplus-AG/ifc-lite/commit/51cb84d29c5d6add21d94ffd9947f7c6884f5b39), [`eb8c3d6`](https://github.com/LTplus-AG/ifc-lite/commit/eb8c3d66a8a9091aecb947ceeb2b2dcae189d533), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9), [`b8a9cde`](https://github.com/LTplus-AG/ifc-lite/commit/b8a9cde0a7dfe40137632bf083875961efb57c1a), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`73c0c5d`](https://github.com/LTplus-AG/ifc-lite/commit/73c0c5de3981987d6672de19cef2c64d61259277), [`074178f`](https://github.com/LTplus-AG/ifc-lite/commit/074178f651c21dacbfbec33534701a59a7e81ace), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`bd15b3f`](https://github.com/LTplus-AG/ifc-lite/commit/bd15b3f607f43ab47c8f4d530ed95231f802e15c), [`eebb00e`](https://github.com/LTplus-AG/ifc-lite/commit/eebb00e52719e0254d1626f791740ce7fe7489a9), [`94324e2`](https://github.com/LTplus-AG/ifc-lite/commit/94324e2a69a6cf41cf23488ccdc56b2b7d2c069f), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`46f79e3`](https://github.com/LTplus-AG/ifc-lite/commit/46f79e38649c6d78753587aeaefbf3d5bbef0d95), [`29688df`](https://github.com/LTplus-AG/ifc-lite/commit/29688df238998baea77b3fe55afe113b40c13eae), [`d6f65a0`](https://github.com/LTplus-AG/ifc-lite/commit/d6f65a009b72bef2f11c65e2b577b4d621abd0eb), [`4041f2f`](https://github.com/LTplus-AG/ifc-lite/commit/4041f2f75ae136a400e11de5c546bb136e97e8ef), [`a341dc9`](https://github.com/LTplus-AG/ifc-lite/commit/a341dc9512531a353c12d264b806a527d8de63f6), [`b9206c9`](https://github.com/LTplus-AG/ifc-lite/commit/b9206c94dceef0041dcf37e4cfe44cf09f4b4d7b), [`70ad6a7`](https://github.com/LTplus-AG/ifc-lite/commit/70ad6a7c77b73d6a04a7d842a64ce4a014451e68), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`1c12066`](https://github.com/LTplus-AG/ifc-lite/commit/1c12066f096f52389277b5fce738fc7e03a5334d), [`f942fb6`](https://github.com/LTplus-AG/ifc-lite/commit/f942fb6c48ac9be1464e49fd963340835a72945d), [`79716f9`](https://github.com/LTplus-AG/ifc-lite/commit/79716f9828e4f57bedeaef66292233806b15edf7), [`d05f542`](https://github.com/LTplus-AG/ifc-lite/commit/d05f5423a7caf761f0a2e12d064d85e84355d031), [`9132f7a`](https://github.com/LTplus-AG/ifc-lite/commit/9132f7ab81939eb145e8fe1b26eb1e9048321638), [`58691b3`](https://github.com/LTplus-AG/ifc-lite/commit/58691b362d67ab87f666d76d6ee27e39d1ec45f9), [`610d7f2`](https://github.com/LTplus-AG/ifc-lite/commit/610d7f29708bb4febf7dd9a8d716a8e5e0b4dba4), [`5665917`](https://github.com/LTplus-AG/ifc-lite/commit/566591746eead289fcc5aa60258ef96b30366456), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`94bd946`](https://github.com/LTplus-AG/ifc-lite/commit/94bd946d7a4e9ab98c5e9a950fa6e8a8e39b5316), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`becc9dc`](https://github.com/LTplus-AG/ifc-lite/commit/becc9dc4bd33267dbe8522f788fb8936dd349b70), [`24b7921`](https://github.com/LTplus-AG/ifc-lite/commit/24b79210c442f44614d5786ff2986ee3a2b9c0d7), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`685b541`](https://github.com/LTplus-AG/ifc-lite/commit/685b5414f57eec64c74e056b9b51b6b8ffe3a88f), [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1), [`7e8d225`](https://github.com/LTplus-AG/ifc-lite/commit/7e8d225273d3f20d727dac879e31ac4e6ce165bb), [`fc6f49c`](https://github.com/LTplus-AG/ifc-lite/commit/fc6f49c79485640073b924df86a0973c691b7a5f), [`6314cbe`](https://github.com/LTplus-AG/ifc-lite/commit/6314cbed245efb39552487307be55b6884fd0b97), [`fbda35b`](https://github.com/LTplus-AG/ifc-lite/commit/fbda35b5bbf5475fe99d85301aff728624058f8d), [`f66adb5`](https://github.com/LTplus-AG/ifc-lite/commit/f66adb5fa9a35bf4ae4a9a9e9f36e477f815ad35), [`decff6b`](https://github.com/LTplus-AG/ifc-lite/commit/decff6bc31589df65bdd8dd20e72a0b840a4be7a), [`affda87`](https://github.com/LTplus-AG/ifc-lite/commit/affda87e1b892b608d5790387a3ab3315d47ae8c), [`316c0bf`](https://github.com/LTplus-AG/ifc-lite/commit/316c0bf248ca2573cc63acf421e4ccba4c7638c7), [`24b7921`](https://github.com/LTplus-AG/ifc-lite/commit/24b79210c442f44614d5786ff2986ee3a2b9c0d7), [`07ed0dd`](https://github.com/LTplus-AG/ifc-lite/commit/07ed0ddaf4e527f1fff3704cc0d36e700fcde1a7), [`b0f3b80`](https://github.com/LTplus-AG/ifc-lite/commit/b0f3b803d70442307b6741b78b85adef976e6f63), [`1d71f36`](https://github.com/LTplus-AG/ifc-lite/commit/1d71f366e11043a80fa81055323b5118d84d213e), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`9f48e65`](https://github.com/LTplus-AG/ifc-lite/commit/9f48e653f8264d303f70f47370be727ebca6049a), [`2e13572`](https://github.com/LTplus-AG/ifc-lite/commit/2e135720996f3a3d48ec830f6895ac304f69e5dd), [`621de01`](https://github.com/LTplus-AG/ifc-lite/commit/621de015a52e65493fcda331ccaf9ffcfb626a47), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d), [`18b082f`](https://github.com/LTplus-AG/ifc-lite/commit/18b082ff95eedf847d29108726d4fee63c93057e), [`4175a1e`](https://github.com/LTplus-AG/ifc-lite/commit/4175a1e0e8b055de2a5c58288a87b84c3c85c610), [`18650b0`](https://github.com/LTplus-AG/ifc-lite/commit/18650b0c67973833f675c6b8128ab55250a47efd)]:
  - @ifc-lite/bcf@4.2.0
  - @ifc-lite/mutations@2.7.0
  - @ifc-lite/geometry@7.5.1
  - @ifc-lite/collab@0.9.0
  - @ifc-lite/data@5.1.0
  - @ifc-lite/clash@2.3.2
  - @ifc-lite/parser@8.1.0
  - @ifc-lite/ids@3.0.0
  - @ifc-lite/export@4.7.0
  - @ifc-lite/create@2.9.0
  - @ifc-lite/flow-nodes@0.3.0
  - @ifc-lite/ifcx@4.2.0
  - @ifc-lite/flow@0.3.0
  - @ifc-lite/rules@0.3.0
  - @ifc-lite/sdk@7.1.0
  - @ifc-lite/diff@0.10.0
  - @ifc-lite/viewer-core@0.2.22
  - @ifc-lite/merge@0.4.7

## 0.19.0

### Minor Changes

- [#5171](https://github.com/LTplus-AG/ifc-lite/pull/5171) [`9739441`](https://github.com/LTplus-AG/ifc-lite/commit/9739441c1d0bd36c92bd492013c141b8a8f4a990) Thanks [@louistrue](https://github.com/louistrue)! - CLI/MCP parity for `.rules.json` information-validation rule sets ([#5138](https://github.com/LTplus-AG/ifc-lite/issues/5138) PR 7b), running the same `@ifc-lite/rules` engine (`runRuleSet`) the viewer's Data Validation panel runs — no second evaluator, no parity fixture. New `ifc-lite check <model.ifc>... --rules <file.rules.json> [--format json|table] [--fail-on error|warning]`, exit `0` all pass / `1` any fail / `2` any rule error or unreadable input. `ifc-lite delivery` recipes gain an additive `rules: string[]` field (tri-state `pass`/`fail`/`error`, mirroring `ids`). New MCP tool `check_rules` wraps the same engine against every model in scope.
  
  `@ifc-lite/cache` gains `computeSourceFingerprint`/`computeSourceFingerprintFromBlob` plus `sourceModelIdentity(name, bytes)` — the single definition of the `${name}:${hex}` string a rule set's targets are matched against, shared by the CLI and the MCP tool so they cannot drift (moved from the viewer's `hooks/sourceFingerprint.ts`, review finding on [#5171](https://github.com/LTplus-AG/ifc-lite/issues/5171)): a rule set's `targets.modelFingerprints` is saved from the viewer's `FederatedModel.sourceFingerprint`, so a headless caller (the CLI, the MCP server) needs the SAME spread-sampled xxhash64 to resolve it — a SHA-256 of the full bytes, what `ifc-lite check`/`delivery` used before this fix, can never match it. `@ifc-lite/viewer` is a private, unpublished app and gets no changeset entry of its own — its import of this code moved from a local hook to `@ifc-lite/cache`, an internal refactor with no published-API surface of its own.

- [#5090](https://github.com/LTplus-AG/ifc-lite/pull/5090) [`3a2b62f`](https://github.com/LTplus-AG/ifc-lite/commit/3a2b62f2d36bfb740c3551e86e8641d7e8f596b5) Thanks [@louistrue](https://github.com/louistrue)! - Fix silent structural-analysis data loss on IFC4 → IFC2X3 conversion: `IfcStructuralLoadCase`, `IfcStructuralCurveAction` and `IfcStructuralSurfaceAction` now map to their real IFC2X3 targets (`IfcStructuralLoadGroup`, `IfcStructuralLinearAction`, `IfcStructuralPlanarAction`) instead of becoming generic `IFCPROXY` placeholders. Add `analyzeConversionLoss`/`classifyEntityTypeConversion` (`@ifc-lite/export`), a per-type schema-conversion loss report computed without attempting the export, so a type with no representation at all in the target schema is named — with its express ids and the attributes it cannot carry — instead of surfacing as an uncaught exception from the middle of a full export. `ifc-lite convert` now prints this report and refuses cleanly, before writing any file, when the source contains a type the target schema cannot represent at all. Add the missing `structural_data` MCP tool so an MCP client can read the structural analysis model, matching the CLI/SDK/viewer coverage `bim.structural` already had.

### Patch Changes

- [#5231](https://github.com/LTplus-AG/ifc-lite/pull/5231) [`b0d489e`](https://github.com/LTplus-AG/ifc-lite/commit/b0d489ea7270b84c1d373b5e340fc09ba0c798e6) Thanks [@louistrue](https://github.com/louistrue)! - Structural analysis authoring ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167)).
  
  `@ifc-lite/create` gains in-store builders for `IfcStructuralAnalysisModel`, `IfcStructuralCurveMember`, `IfcStructuralPointConnection`, `IfcStructuralLoadGroup`/`IfcStructuralLoadCase`, `IfcStructuralPointAction` and `IfcStructuralLinearAction`, plus `IfcRelConnectsStructuralMember`, `IfcRelConnectsStructuralActivity` and `IfcRelAssignsToGroup`. Each entity owns its representation outright — nothing is shared between entities — and every build result exposes the express ids it owns.
  
  **Breaking for SDK backend implementers:** `StoreBackendMethods` now extends `StructuralStoreBackendMethods`, adding nine required members. Any external implementation of that interface stops compiling until it supplies them (the in-repo CLI, viewer and MCP backends are updated here). Nothing else in the SDK surface changed shape.
  
  `bim.store.addStructural*` reaches them through a shared `createStructuralStoreBackend` factory, wired into the CLI backend and the viewer store adapter from the same per-call resolution the cost surface uses, so an entity authored through either is visible to the next call on the other. MCP v0.1 authors through `entity_create` and refuses these explicitly.
- Updated dependencies [[`9739441`](https://github.com/LTplus-AG/ifc-lite/commit/9739441c1d0bd36c92bd492013c141b8a8f4a990), [`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8), [`f87bed2`](https://github.com/LTplus-AG/ifc-lite/commit/f87bed29a52610b66b3d0ee510406ce087a66621), [`bef4149`](https://github.com/LTplus-AG/ifc-lite/commit/bef41495ccdcf1dbc8e5024f633c74b44ccef137), [`04ef10f`](https://github.com/LTplus-AG/ifc-lite/commit/04ef10fef50f8e53e96430741afc27a69ebff906), [`8356b8e`](https://github.com/LTplus-AG/ifc-lite/commit/8356b8ea43968a291cb8117736bf8cb4e9c4cdfa), [`35e54fc`](https://github.com/LTplus-AG/ifc-lite/commit/35e54fc20bc8a7632b9caec26cdb820e1ee0c0b7), [`06a336d`](https://github.com/LTplus-AG/ifc-lite/commit/06a336d512fc4470cb7372b33a5f8eea2aa1c070), [`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8), [`3a2b62f`](https://github.com/LTplus-AG/ifc-lite/commit/3a2b62f2d36bfb740c3551e86e8641d7e8f596b5), [`b0d489e`](https://github.com/LTplus-AG/ifc-lite/commit/b0d489ea7270b84c1d373b5e340fc09ba0c798e6)]:
  - @ifc-lite/cache@3.6.0
  - @ifc-lite/create@2.8.0
  - @ifc-lite/sdk@7.0.0
  - @ifc-lite/mutations@2.6.0
  - @ifc-lite/ids@2.0.0
  - @ifc-lite/export@4.6.0
  - @ifc-lite/geometry@7.5.0
  - @ifc-lite/rules@0.2.0
  - @ifc-lite/viewer-core@0.2.21
  - @ifc-lite/ifcx@4.1.3

## 0.18.0

### Minor Changes

- [#4977](https://github.com/LTplus-AG/ifc-lite/pull/4977) [`7556ce5`](https://github.com/LTplus-AG/ifc-lite/commit/7556ce5bb330ae37d089226f28e5c3049346c0a7) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite diff --by-content --geometry` runs the wasm mesh pass in Node (`setComputeGeometryHashes`, `geometryHashValues` / `geometryAabbValues` / `geometryVolumeValues`) and attaches world geometry hashes, bounding boxes and volumes to both files' fingerprints, promoting the comparison from `scope: 'data'` to `scope: 'both'` — so re-GUIDed elements are told apart by world geometry when their data alone is ambiguous, and moved/reshaped pairs are reported as such instead of a bare `renamed`. Skips gracefully with a stderr warning (pointing at `pnpm build:wasm:fetch`) when the wasm runtime is not built on the host, rather than failing the diff. New `--split-merge` / `--successors` flags opt into the two geometry-only detection stages, effective together with `--geometry`.
  
  `model_diff`'s `by_content` mode gains matching `split_merge` / `successors` boolean params; this server has no geometry pipeline yet, so both currently produce no claims (the engine's abstention, not an error) — the plumbing is in place for when one lands ([#4956](https://github.com/LTplus-AG/ifc-lite/issues/4956)).

- [#5009](https://github.com/LTplus-AG/ifc-lite/pull/5009) [`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43) Thanks [@louistrue](https://github.com/louistrue)! - Index every schema-resolvable `IfcRelationship` subtype as an exact typed edge, expose exact inbound/outbound relationship rows through the SDK, MCP, and viewer, and allow `related()` queries for every indexed `IfcRel*` name. Bump the cache format so graphs cached before the expanded indexing are reparsed instead of silently omitting the new edge buckets. `@ifc-lite/parser` also exports `resolveEffectiveEntityRecord`, the one place a read model folds a queued retype (name-based re-layout), named and positional edits into an entity record exactly as export writes it; the CLI, MCP and viewer read surfaces use it.

- [#4967](https://github.com/LTplus-AG/ifc-lite/pull/4967) [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca) Thanks [@louistrue](https://github.com/louistrue)! - Adapters for the successor-matching work (issue [#4955](https://github.com/LTplus-AG/ifc-lite/issues/4955)). **parser**: `spatialContainerPath` (an element's nearest spatial container as a name path, never GlobalIds) and `authoredKeyValue` / `parseAuthoredKeySpec` (an authored identifier: `Tag`, or `Pset.Prop`), shared by every diff adapter so three copies cannot drift. **cli**: `diff --key-from Tag|Pset.Prop` keys the comparison on an authored identifier (`prop:<value>` where present and unique, GlobalId elsewhere, shared values refused with a warning); `--lineage-out` / `--lineage-in` write and replay the 1:k lineage; `--accept <map.json>` folds a reviewed identity map into it as `replaced`; `--lineage-out` refuses to overwrite an input model like `--identity-out` does; and a new `ifc-lite rekey <table.csv|json> --lineage F --out F [--key-column] [--policy] [--orphans]` carries an external table across a revision. Every fingerprint now carries `container`. **mcp**: `model_diff` gains `key_from` and echoes `keyProperty` / `duplicateAuthoredKeys`. **viewer**: the compare adapter accepts `keyProperty` and fills `container`; a report row compared on an authored key exports it in a `Key` column (present only when one was used, so existing CSVs are byte-identical) and never in the GlobalId column; BCF text prints `Key:` for it.

### Patch Changes

- [#5017](https://github.com/LTplus-AG/ifc-lite/pull/5017) [`55d4354`](https://github.com/LTplus-AG/ifc-lite/commit/55d43541c7dfce6006d391a5034169ea54014d5f) Thanks [@louistrue](https://github.com/louistrue)! - Expose loaded-model cost authoring through `bim.store`, wire it into the CLI headless backend, and make headless cost reads observe the active mutation overlay.

- [#4957](https://github.com/LTplus-AG/ifc-lite/pull/4957) [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77) Thanks [@louistrue](https://github.com/louistrue)! - `EntityTable.getTypeName()` returns the literal string `'Unknown'`, not `null`/`undefined`, for rows it can't resolve, so `getTypeName(id) || fallback` silently kept `'Unknown'` instead of falling back — breaking element duplication on imported models ([#4933](https://github.com/LTplus-AG/ifc-lite/issues/4933)) among other call sites. Added `resolvedTypeName()` to `@ifc-lite/data` (returns `undefined` for the sentinel) and switched every affected lookup in `create`/`parser`/`cli`/`mcp` to use it.

- [#5005](https://github.com/LTplus-AG/ifc-lite/pull/5005) [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe) Thanks [@louistrue](https://github.com/louistrue)! - `lineageOfDiff` now classifies an identity-map alias whose reason carries the `successor:` prefix as `replaced`, instead of always `identity`, while `--lineage-in` preserves the incoming artifact's explicit relation even when its free-form reason suggests otherwise (issue [#4989](https://github.com/LTplus-AG/ifc-lite/issues/4989)). This fixes replay without rewriting valid version-1 lineage semantics. Keyed lineage sidecars now use version 2, matching keyed identity maps, so old readers refuse authored keys instead of mistaking them for GlobalIds. The CLI also persists case-insensitive `--key-from tag` as canonical `Tag`, keeping its sidecars compatible with the viewer. CLI and MCP comparisons now fall back on both revisions when an authored key collides on either side, and shared `Pset.Property` identity lookup searches every same-named property set.

- [#4963](https://github.com/LTplus-AG/ifc-lite/pull/4963) [`62a57f7`](https://github.com/LTplus-AG/ifc-lite/commit/62a57f7e991202500b2e9c3d553376f9c45fd2c5) Thanks [@louistrue](https://github.com/louistrue)! - **diff**: content matching gains a geometry-only step (issue [#4955](https://github.com/LTplus-AG/ifc-lite/issues/4955)) that pairs an element deleted and redrawn in the same place with the same shape whose data changed — the wall an authoring tool auto-renamed on redraw. Tier 1 only fires inside a (`ifcType`, `dataHash`) bucket, so a renamed redraw landed in a different bucket from its previous revision and read as an add plus a delete. The new step re-buckets the residue by (`ifcType`, world geometry hash) between tier 1 and tiers 2–3 and retires a 1:1 bucket whose bounding boxes agree as a new retiring kind, `respecified`, tier `geometry-only`, with `ContentMatch.changedComponents` naming the data slices that moved and `ContentMatch.geometryHash` carrying the shared hash. An N:N geometry bucket is reported as `ambiguous` and retires nothing. Ordering is load-bearing: run after the positional tier, a slightly moved same-data neighbour would be paired to the stranded element on weaker evidence. `identityMapFromContentMatches` mints `content-match:respecified`. Existing callers get byte-identical results wherever no such pair exists. The viewer Compare panel, the MCP `model_diff` listing order and the CLI `--by-content` hint know the new kind.
- Updated dependencies [[`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077), [`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`b399a49`](https://github.com/LTplus-AG/ifc-lite/commit/b399a49cbccc0456eae50cc50521674336632d1a), [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837), [`55d4354`](https://github.com/LTplus-AG/ifc-lite/commit/55d43541c7dfce6006d391a5034169ea54014d5f), [`e2ca87d`](https://github.com/LTplus-AG/ifc-lite/commit/e2ca87d9b8f25be2ffeabd5843cbadc4154471c0), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`9c41278`](https://github.com/LTplus-AG/ifc-lite/commit/9c412786c4fa21f4ace497e7408bad7d742bdf24), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe), [`6a5f3f2`](https://github.com/LTplus-AG/ifc-lite/commit/6a5f3f2ae703ce170b890f85535af846251d3ab7), [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca), [`0a62c19`](https://github.com/LTplus-AG/ifc-lite/commit/0a62c196a05fb47fc2bf6c0c083ea32ed20dd1d8), [`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077), [`ec114fe`](https://github.com/LTplus-AG/ifc-lite/commit/ec114fefabfd1b3a23d6a25545610652db6c5342), [`62a57f7`](https://github.com/LTplus-AG/ifc-lite/commit/62a57f7e991202500b2e9c3d553376f9c45fd2c5), [`e30b86c`](https://github.com/LTplus-AG/ifc-lite/commit/e30b86cacf142c64a3bdbf310861ac7bf12a3f1b), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c), [`fc72af0`](https://github.com/LTplus-AG/ifc-lite/commit/fc72af07fab21f0359002346ae5be60e085b8a41)]:
  - @ifc-lite/query@2.5.0
  - @ifc-lite/data@5.0.0
  - @ifc-lite/parser@8.0.0
  - @ifc-lite/sdk@6.4.0
  - @ifc-lite/extensions@0.8.0
  - @ifc-lite/export@4.5.0
  - @ifc-lite/create@2.7.0
  - @ifc-lite/mutations@2.5.0
  - @ifc-lite/geometry@7.4.0
  - @ifc-lite/diff@0.9.0
  - @ifc-lite/collab@0.8.1
  - @ifc-lite/ids@1.17.4
  - @ifc-lite/ifcx@4.1.2
  - @ifc-lite/clash@2.3.1
  - @ifc-lite/merge@0.4.6

## 0.17.0

### Minor Changes

- [#4867](https://github.com/LTplus-AG/ifc-lite/pull/4867) [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053) Thanks [@louistrue](https://github.com/louistrue)! - Expose the canonical IFC 5D cost read model and decimal evaluation through
  `bim.cost`, CLI/headless and MCP backends, MCP tools, viewer-local SDK calls,
  remote capability reporting, and the sandbox bridge.
  
  Bound public cost-evaluation precision to 1 through 10,000 significant digits
  so caller-controlled division cannot request impractical decimal output.

### Patch Changes

- Updated dependencies [[`1cc533f`](https://github.com/LTplus-AG/ifc-lite/commit/1cc533f5ca326a8d574ca5e870dfdafec7df32d0), [`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744), [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053), [`8733dc9`](https://github.com/LTplus-AG/ifc-lite/commit/8733dc9cb391344606b9bc59beb00a6f9d1de135), [`20bff7c`](https://github.com/LTplus-AG/ifc-lite/commit/20bff7c4069d267aa2662266b6213c3b2b406753)]:
  - @ifc-lite/bcf@4.1.0
  - @ifc-lite/clash@2.3.0
  - @ifc-lite/geometry@7.2.0
  - @ifc-lite/sdk@6.2.0
  - @ifc-lite/parser@7.0.0
  - @ifc-lite/create@2.6.0
  - @ifc-lite/export@4.3.5
  - @ifc-lite/ids@1.17.2
  - @ifc-lite/query@2.4.1

## 0.16.0

### Minor Changes

- [#4774](https://github.com/LTplus-AG/ifc-lite/pull/4774) [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `query_entities` gains an optional `selector` input, an IfcOpenShell-style selector string (e.g. `"IfcWall, Pset_WallCommon.FireRating=2HR"`). Selector classes union with `type`/`types`; selector property comparisons and `property` narrow the result together. Reuses the SDK's `QueryBuilder.select()` (`@ifc-lite/query`'s shared translator), so it cannot read selector text differently than the CLI's `--select` flag. A selector construct outside the supported lossless subset (see the SDK/query changeset) surfaces as a clean `isError` result naming it, rather than a silently empty or partial result.
  
  Also fixes a pre-existing gap in `descriptor.filters` matching (shared with `property`/`.where()`): a `Qto_` filter previously matched zero entities even when the quantity was present, because the query backend only checked property sets, never quantity sets. It now falls back to quantity sets when no property set matches.

### Patch Changes

- [#4776](https://github.com/LTplus-AG/ifc-lite/pull/4776) [`b1f9519`](https://github.com/LTplus-AG/ifc-lite/commit/b1f95194150893d56b6955273cd540fccf2b16be) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Deduplicate `matchesPropertyFilter`: the CLI and MCP query backends each carried their own copy of this `entities()`/`query_entities` filter predicate (`packages/cli/src/property-filter-match.ts`, `packages/mcp/src/property-filter-match.ts`) — functional twins differing only in comments, with nothing enforcing they stayed identical. One of the comments claimed a "can't drift" guarantee the code never actually enforced. Both packages already depend on `@ifc-lite/query` for the helpers this function is built from, so there is now exactly one implementation, exported from `@ifc-lite/query`, that both `HeadlessBackend` (CLI) and the MCP backend import. No behavior change.

- [#4748](https://github.com/LTplus-AG/ifc-lite/pull/4748) [`36fa88e`](https://github.com/LTplus-AG/ifc-lite/commit/36fa88e8862416ac6a9f493135c6fdfca793d0eb) Thanks [@louistrue](https://github.com/louistrue)! - `bim.export.ifc()` no longer exports the whole model when an isolation filter matched nothing. The ref list carried two meanings on one argument: a non-empty array isolated to those entities, and an empty array meant "no filter, export everything". A caller whose filter matched zero entities passed the empty array and got every entity back, reported as success. That is the same null-vs-empty collapse [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364)/[#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) removed from the GLB and OBJ bindings and [#4659](https://github.com/LTplus-AG/ifc-lite/issues/4659) from the JSON-LD and STEP ones, and it is why every in-repo caller had to carry its own zero-match guard to stay safe. The viewer's MCP playground `export_ifc` had none, so `global_ids` that matched nothing staged the entire model as a download and described it as the requested subset.
  
  `refs` is now optional: omit it (or pass `undefined`/`null`) for "no isolation filter", and pass an array for an active one. An active filter that matched nothing is refused with an error instead of widened back to a whole-model export. The check lives in `ExportNamespace.ifc`, the one point every surface (CLI, MCP, playground, sandboxed scripts, viewer) reaches a STEP export through, and the absence travels down with the call: a backend now receives `undefined` for "no filter" and never an empty array. The viewer's export adapter, which needs a model id and so refuses an empty ref list, uses that to export the active model whole; the sandbox bridge keeps an omitted `entities` argument omitted rather than turning it into `[]` (`bim.export.csv()` still answers an empty list, unchanged).
  
  **Migration:** replace `bim.export.ifc([], options)` with `bim.export.ifc(undefined, options)` (or `bim.export.ifc()`), which is the same whole-model export. A call site that builds `refs` from a query keeps passing the array and now gets an error rather than the whole model when the query matched nothing. A custom `BimBackend` sees `undefined` where it used to see `[]` for an unfiltered export.
- Updated dependencies [[`e8e319f`](https://github.com/LTplus-AG/ifc-lite/commit/e8e319ff76e4dac5e0d0de3cc0a00b4d9f3c8e76), [`b1f9519`](https://github.com/LTplus-AG/ifc-lite/commit/b1f95194150893d56b6955273cd540fccf2b16be), [`f55d749`](https://github.com/LTplus-AG/ifc-lite/commit/f55d7492893406a59d86a6cba4b41a80aa2589d9), [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544), [`d342909`](https://github.com/LTplus-AG/ifc-lite/commit/d3429093f06cb8f5405ac9792ec2aadbcf69f140), [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544), [`36fa88e`](https://github.com/LTplus-AG/ifc-lite/commit/36fa88e8862416ac6a9f493135c6fdfca793d0eb)]:
  - @ifc-lite/export@4.3.3
  - @ifc-lite/query@2.4.0
  - @ifc-lite/geometry@7.0.1
  - @ifc-lite/sdk@6.0.0
  - @ifc-lite/ids@1.17.0
  - @ifc-lite/viewer-core@0.2.19

## 0.15.0

### Minor Changes

- [#4677](https://github.com/LTplus-AG/ifc-lite/pull/4677) [`4db9471`](https://github.com/LTplus-AG/ifc-lite/commit/4db9471098a42ed948c4920cce1cb71a99d60d6a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added `bim.structural` — a read-only query surface over the structural analysis data `extractStructuralOnDemand` already parses (analysis models, members, connections, actions/reactions, load groups, result groups). `bim.structural.data()` returns the full extraction plus `loadsTruncated`; `analysisModels()`, `members()`, `connections()`, `activities()`, `loadGroups()` and `resultGroups()` are convenience accessors over the same collections. Every consumer of `data()` — the SDK namespace, the sandbox script bridge, and both headless backends (CLI, MCP) plus the viewer's local backend — forwards `loadsTruncated` unchanged rather than defaulting it away, so a caller reading an applied load's configuration can tell a genuinely small load tree from one a reader bound (nesting depth, node budget, or a cycle guard) cut short.
  
  This is layer 3 of [#4206](https://github.com/LTplus-AG/ifc-lite/issues/4206)'s six-layer structural analysis stack (semantic extraction, the read model, this query surface). A properties-card / panel UI, geometry, and a write/round-trip serializer remain out of scope for this change.

### Patch Changes

- Updated dependencies [[`bb42608`](https://github.com/LTplus-AG/ifc-lite/commit/bb426086f8a3e07d1035f2baa3be973c41cba3e0), [`a1b2b77`](https://github.com/LTplus-AG/ifc-lite/commit/a1b2b77d7d3de6878d14e73d888e04b50295a5e2), [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa), [`a2bc270`](https://github.com/LTplus-AG/ifc-lite/commit/a2bc270fb652466f4bd30511aa560997637ee83b), [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c), [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf), [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b), [`2ecf0f0`](https://github.com/LTplus-AG/ifc-lite/commit/2ecf0f096d0f2d6079963040d3293e5964785486), [`4db9471`](https://github.com/LTplus-AG/ifc-lite/commit/4db9471098a42ed948c4920cce1cb71a99d60d6a), [`4986957`](https://github.com/LTplus-AG/ifc-lite/commit/4986957c383b88616f3807ee5fe27d41fb0380f4), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7)]:
  - @ifc-lite/parser@6.4.0
  - @ifc-lite/export@4.3.2
  - @ifc-lite/geometry@7.0.0
  - @ifc-lite/data@4.4.0
  - @ifc-lite/query@2.3.4
  - @ifc-lite/sdk@5.1.0
  - @ifc-lite/clash@2.2.1
  - @ifc-lite/viewer-core@0.2.18
  - @ifc-lite/ids@1.16.6

## 0.14.2

### Patch Changes

- Updated dependencies [[`ec0fcfe`](https://github.com/LTplus-AG/ifc-lite/commit/ec0fcfe5cccec94b28fa1887822f0046b7522812), [`e18a434`](https://github.com/LTplus-AG/ifc-lite/commit/e18a434ec2258e474728bd9a90146486b38efedb), [`8d49593`](https://github.com/LTplus-AG/ifc-lite/commit/8d49593994df9a11b9d658397b70e9211496ce28), [`74aa364`](https://github.com/LTplus-AG/ifc-lite/commit/74aa364a14360f2af67a1902d7760b623d95c029), [`53003de`](https://github.com/LTplus-AG/ifc-lite/commit/53003de1e36a956b7f51e9dffc035218477d5d3c), [`315b5cc`](https://github.com/LTplus-AG/ifc-lite/commit/315b5cc5f2dc9b4add51c60bb891bfcf52f654da), [`5583362`](https://github.com/LTplus-AG/ifc-lite/commit/5583362ea8d7c988c84d44bf3b27c6c72fb6b798), [`4ab63cd`](https://github.com/LTplus-AG/ifc-lite/commit/4ab63cd72e374dbdc98b6f59599fb9d2050f0f85)]:
  - @ifc-lite/clash@2.2.0
  - @ifc-lite/export@4.3.0
  - @ifc-lite/collab@0.8.0
  - @ifc-lite/parser@6.2.0
  - @ifc-lite/mutations@2.3.0
  - @ifc-lite/geometry@6.0.0
  - @ifc-lite/viewer-core@0.2.17
  - @ifc-lite/ifcx@4.1.1
  - @ifc-lite/ids@1.16.3
  - @ifc-lite/query@2.3.2

## 0.14.1

### Patch Changes

- [#4364](https://github.com/LTplus-AG/ifc-lite/pull/4364) [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix GLB export silently exporting the whole model when an active isolation filter matches zero elements (reachable through "Export Visible Only" after filtering the hierarchy panel's Class tab to a type present only in a federated model's other member — the [#4328](https://github.com/LTplus-AG/ifc-lite/issues/4328) scenario, for the GLB exporter specifically).
  
  `GltfOptions::isolated` (Rust) and `GeometryProcessor.exportGlb`'s `isolated` parameter (TS, across the wasm boundary) collapsed "no isolation filter" and "isolation active, zero matches" into the same empty value, so both read as "export everything". They now distinguish the two the way `packages/export/src/reference-collector.ts` and `packages/renderer/src/entity-visibility.ts` already do: `isolated: Option<Vec<u32>>` on the Rust side (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), `Uint32Array | undefined` on the TS side (`undefined` = no filter, an empty array = active but matching nothing). `GLBExportDialog.tsx`'s two assemblers (from-meshes and the from-bytes/wasm fast path) both preserve this distinction end to end instead of collapsing it back to a boolean.
  
  Same-PR follow-up: `ifc-lite export --format glb`/`gltf` (`packages/cli/src/commands/export-rust-formats.ts`) and the MCP `export_glb` tool (`packages/mcp/src/tools/export.ts`) both pass an explicit empty `Uint32Array` to `exportGlb` whenever no `--type`/`type` filter is requested — under the new convention that reads as "isolation active, matches nothing" and made every unfiltered GLB export fail closed with a misleading "0 meshes" error. Both now pass `undefined` when their filter is inactive.

- [#4364](https://github.com/LTplus-AG/ifc-lite/pull/4364) [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix OBJ export silently exporting the whole model when an active isolation filter matches zero elements — the OBJ twin of the GLB fix in [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) (itself the [#4328](https://github.com/LTplus-AG/ifc-lite/issues/4328) scenario: filtering the hierarchy panel's Class tab to a type present only in a federated model's other member, then exporting "Visible Only").
  
  `ObjOptions::isolated` (Rust, `rust/export/src/obj.rs`) and the wasm `exportObj` binding (`rust/wasm-bindings/src/api/export_obj.rs`) collapsed "no isolation filter" and "isolation active, zero matches" into the same empty value via `Vec::is_empty()`, so both read as "export everything". They now distinguish the two the same way `GltfOptions::isolated` does after [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364): `isolated: Option<Vec<u32>>` on the Rust side (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), `Uint32Array | undefined` on the TS side (`undefined` = no filter, an empty array = active but matching nothing) — `GeometryProcessor.exportObj` / `IfcLiteBridge.exportObj` in `packages/geometry/src`.
  
  Same-PR follow-up, mirroring the one [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) needed for GLB: `ifc-lite export --format obj` (`packages/cli/src/commands/export-rust-formats.ts`) and the MCP `export_obj` tool (`packages/mcp/src/tools/export.ts`) both used to pass an explicit empty `Uint32Array` to `exportObj` whenever no `--type`/`type` filter was requested — under the new convention that reads as "isolation active, matches nothing" and would have made every unfiltered OBJ export fail closed with a misleading "0 meshes" error. Both now pass `undefined` when their filter is inactive.
  
  Also adds a zero-output guard to the CLI's OBJ export path, closing the asymmetry with GLB's `countGlbMeshes` defense-in-depth check: unlike `exportGlb`, the Rust OBJ exporter has no "no render geometry" error signal — it always returns a string, even a header-only one with zero vertices. `@ifc-lite/export` gains `countObjVertices` (`packages/export/src/obj.ts`), and `export-rust-formats.ts`'s OBJ branch now `fatal()`s when it comes back 0 rather than writing that small-but-non-zero-byte file as a reported success.
  
  `packages/geometry/src/index.ts`'s two isolation-semantics doc comments (added for `exportObj`, already present for `exportGlb`-adjacent code) are folded into the existing exporter docblock rather than left as a second block, to stay under `check-module-size.mjs`'s ratchet once `main`'s current budget for this file applies — no information lost, just consolidated.
- Updated dependencies [[`9a271dc`](https://github.com/LTplus-AG/ifc-lite/commit/9a271dcb19dff2f9bca72fc3505ce5a71b3e800b), [`3fdbc2b`](https://github.com/LTplus-AG/ifc-lite/commit/3fdbc2b599fad2b1c43ffe014d2bab5f8b8c576c), [`39d5158`](https://github.com/LTplus-AG/ifc-lite/commit/39d5158fd5192a14fc2552d73a531b1334831e5a), [`3a1a322`](https://github.com/LTplus-AG/ifc-lite/commit/3a1a3229412b7822438fa5dba653f6c4e1bd239f), [`7f80d53`](https://github.com/LTplus-AG/ifc-lite/commit/7f80d53d2a2c158a322ec541ce064365f3f3ca8a), [`4c9a88d`](https://github.com/LTplus-AG/ifc-lite/commit/4c9a88d80b9ba9631be97050d896b5f5834d3628), [`4c9a88d`](https://github.com/LTplus-AG/ifc-lite/commit/4c9a88d80b9ba9631be97050d896b5f5834d3628), [`dee75d8`](https://github.com/LTplus-AG/ifc-lite/commit/dee75d86d404e5a5ae15e71910704d970d2426a2), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`5e94b1a`](https://github.com/LTplus-AG/ifc-lite/commit/5e94b1a646d7e02c909b8835f3adf8e0bf4feb5f), [`1878436`](https://github.com/LTplus-AG/ifc-lite/commit/1878436f58d4b11b8cd69ea4d544373ca375b9eb), [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7), [`53c65fe`](https://github.com/LTplus-AG/ifc-lite/commit/53c65fecdac95b4c19a661be923c225d104a7be8), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e)]:
  - @ifc-lite/bcf@4.0.0
  - @ifc-lite/sdk@5.0.0
  - @ifc-lite/parser@6.1.0
  - @ifc-lite/export@4.2.0
  - @ifc-lite/clash@2.1.2
  - @ifc-lite/geometry@5.0.0
  - @ifc-lite/create@2.4.0
  - @ifc-lite/extensions@0.7.0
  - @ifc-lite/data@4.2.0
  - @ifc-lite/query@2.3.1
  - @ifc-lite/viewer-core@0.2.16
  - @ifc-lite/ids@1.16.2

## 0.14.0

### Minor Changes

- [#4216](https://github.com/LTplus-AG/ifc-lite/pull/4216) [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add a semantic drop census to the TypeScript parser ([#4208](https://github.com/LTplus-AG/ifc-lite/issues/4208)): every load now counts how many STEP records were scanned per class, how many entered the entity table, which classes the categoriser fell to `CAT_SKIP` for, which classes are unrecognised by the schema registry, and which `IFCREL*` classes were seen but never indexed as relationship-graph edges. The census is a pure, unit-testable computation (`buildDropCensus` in `@ifc-lite/parser`) built from counts collected during the existing single-pass categorisation, so it adds no extra scan of the file. It is always present on `store.dropCensus` after a parse — its absence, not a zero count, is what means the census did not run — and is now surfaced through `ifc-lite info` (table and `--json` output) and the MCP `model_audit` tool.
  
  Skipped classes are split into `expectedSkippedClasses` and `unexpectedSkippedClasses`, keyed on whether the class's EXPRESS inheritance chain includes `IfcRoot` (i.e. whether it carries a `GlobalId`). Geometry, placement, and style resource records (`IfcCartesianPoint`, `IfcAxis2Placement3D`, `IfcIndexedPolygonalFace`, …) have no `GlobalId`, are never `IfcRoot` descendants, and fall to `CAT_SKIP` on essentially every real IFC file — tessellated geometry alone can be the majority of a file's records. Reporting that at `model_audit`'s `warning` severity unconditionally, as the first cut of this census did, fires on every file and trains people to ignore the warning; `ifc-lite info`'s "In schema: yes" column gave no cue either, since these are all schema-known classes. `unexpectedSkippedClasses` (an `IfcRoot` descendant — something with its own identity — that still fell to `CAT_SKIP`) stays a `warning`; `expectedSkippedClasses` is now `info`. The split is derived from the schema's own inheritance chain, not a hand-maintained allowlist of class names, so it cannot drift as the schema grows and cannot silently reclassify a class that should have stayed loud.
  
  That inheritance-chain split had its own blind spot: `columnar-entity-preparation.ts`'s `RELEVANT_NON_PRODUCT_HELPERS` (`IFCMATERIAL`, `IFCSIUNIT`, `IFCCLASSIFICATION`, `IFCUNITASSIGNMENT`, and 19 other unit/material/classification/document helper classes) are retained by explicit set membership, not by `IfcRoot` descendancy — none of them reach `IfcRoot` in the schema's inheritance chain. If one were ever accidentally dropped from that set, `isRootDescendant` alone would file it under `expectedSkippedClasses` at `info` severity, worded "as expected" — indistinguishable from routine geometry noise, for the entire helper family. `buildDropCensus` now also takes `alwaysRelevantTypes` (the categoriser's own `RELEVANT_NON_PRODUCT_HELPERS` set, passed through rather than duplicated as a second hand-maintained list): a skipped class in that set now lands in `unexpectedSkippedClasses` regardless of `isRootDescendant`.
  
  `ifc-lite info`'s table output rendered `unexpectedSkippedClasses`, `expectedSkippedClasses`, and `unindexedRelClasses` but never `unknownClasses` (classes the bundled schema registry does not recognise at all — vendor extensions or a registry gap), even though the field was already in the `--json` payload. It is now rendered in the table output too; the JSON payload is unchanged.
  
  This instrument does not fix any of the drops it reveals; those are tracked as separate follow-up issues per [#4208](https://github.com/LTplus-AG/ifc-lite/issues/4208)'s scope.

- [#4250](https://github.com/LTplus-AG/ifc-lite/pull/4250) [`cabfd37`](https://github.com/LTplus-AG/ifc-lite/commit/cabfd3752d8dc221042990187669a5670be88df8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added `matches` (regex) to the shared property/quantity comparison operator ([#4094](https://github.com/LTplus-AG/ifc-lite/issues/4094), follow-up to [#4091](https://github.com/LTplus-AG/ifc-lite/issues/4091)). This is one of the three prerequisites [#4094](https://github.com/LTplus-AG/ifc-lite/issues/4094) names for honouring `/regex/` selector text end to end (GlobalId and `+` group support remain open); it now works everywhere `compareFilterValue` already backs `bim.query().where(...)` -- the CLI `HeadlessBackend`, the MCP backend, and the viewer's SDK adapter -- with no further plumbing, since all three already delegated to it.
  
  `expected` is a bare regex source with no `/.../ ` delimiters (the same shape `parseSelector`'s regex literal already carries), tested against `String(actual)`. It is case-sensitive and does not boolean-normalize its operands (unlike every other operator here).
  
  `expected` is caller-supplied and, via the MCP `query_entities` tool, can be agent/LLM-influenced -- `new RegExp(source).test(actual)` is not safe to run on untrusted input: a pattern like `^(a+)+$` is exponential in subject length in V8's backtracking engine (measured: a 35-character non-matching subject already exceeded 30s on a single synchronous call, which on the MCP server blocks every connected client, not just the offending query). Before compiling, a pattern is now rejected -- loudly, by throwing, not by silently returning `false` -- if it is over 200 characters, or if it contains a quantified group with another quantifier inside it (e.g. `(a+)+`), the shape this was measured against. This is a heuristic input constraint, not a proof of linear-time execution: it will reject some patterns that would in fact run fine, and it will not catch every ReDoS-capable shape (e.g. overlapping alternation like `(a|a)*`). A linear-time engine (e.g. RE2) was ruled out -- this environment cannot add a new dependency; a true wall-clock timeout was ruled out too -- `.test()` cannot be interrupted synchronously, and moving the match off the main thread is a much larger, separate change. Residual ReDoS risk from a pattern shape the heuristic does not recognise remains.
  
  A rejected or syntactically-invalid pattern now throws rather than returning `false` -- fixing an inconsistency with this repo's existing fail-loud precedent for caller-supplied input (`--limit`/`--offset` validate up front with `fatal()`). A pattern is also now compiled once and cached by its source string, rather than recompiled for every candidate entity a `where`/`--where` query evaluates.
  
  Reachable from:
  - `bim.query().where(pset, prop, 'matches', pattern)` (SDK, and every backend built on it).
  - The MCP `query_entities` tool's `property.op`.
  - `ifc-lite query --where "Pset.Prop~=pattern"` and `ifc-lite export --where "Pset.Prop~=pattern"` (new `~=` token; plain `~` still means `contains`).
  
  Not included here: `ifc-lite mutate --where` has its own separate, non-delegating comparator (`matchesFilter` in `mutate.ts`) and was left untouched; the CLI `--select`/selector flag, the MCP `selector` parameter, `bim.query().select()`, and the viewer's remaining unsupported selector constructs (`parent=`, `query:`, `+` group unions, material `Category`, GlobalId as a comparison, quantity rows through a property term) are all still open, tracked on [#4094](https://github.com/LTplus-AG/ifc-lite/issues/4094).

### Patch Changes

- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`b5cb19a`](https://github.com/LTplus-AG/ifc-lite/commit/b5cb19ae80610107f7b3b3914efa7234dfbe4999), [`098e241`](https://github.com/LTplus-AG/ifc-lite/commit/098e2419cac5bd72f5524c7cddfa1b4da7971696), [`f794750`](https://github.com/LTplus-AG/ifc-lite/commit/f79475055e9cfe0c7ee19a7732ded546c5a7796a), [`4c58993`](https://github.com/LTplus-AG/ifc-lite/commit/4c5899307dc1e9da62f7a827298d2eb8bb8ada47), [`e119819`](https://github.com/LTplus-AG/ifc-lite/commit/e1198197556375019c5a7820cc7c99da55e5c639), [`b0700f2`](https://github.com/LTplus-AG/ifc-lite/commit/b0700f25434d1cf1ec5f7438a8e27c09188208ec), [`12e69fe`](https://github.com/LTplus-AG/ifc-lite/commit/12e69feb363ea31fb2c3513436366b01c54251e9), [`83fb539`](https://github.com/LTplus-AG/ifc-lite/commit/83fb539395e3638eb4c72a5c0fb2c508a8746adb), [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65), [`92e5903`](https://github.com/LTplus-AG/ifc-lite/commit/92e59033708882e9d40eaad0cddc7aab1468d2b4), [`0581b28`](https://github.com/LTplus-AG/ifc-lite/commit/0581b28ff4cebf20de2d973b7a9b2f81dcf47275), [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366), [`6f0078b`](https://github.com/LTplus-AG/ifc-lite/commit/6f0078bc8ae697c9e6f91ae5b36546476b0fee5b), [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724), [`7179a9c`](https://github.com/LTplus-AG/ifc-lite/commit/7179a9c6c2d0620f6bd3260e37b80c771697ce85), [`dbf513b`](https://github.com/LTplus-AG/ifc-lite/commit/dbf513b785f1dbc2f2dce5c173d28fd5ab65aa0c), [`637048a`](https://github.com/LTplus-AG/ifc-lite/commit/637048ad9a36c634670210bdf222c1764a2a2386), [`997ba26`](https://github.com/LTplus-AG/ifc-lite/commit/997ba26adcbc170666fc086289fd21edb78813b1), [`fc4b6ab`](https://github.com/LTplus-AG/ifc-lite/commit/fc4b6ab4a80a3bcd1a30027b45f30e25ebf2434f), [`8fbd804`](https://github.com/LTplus-AG/ifc-lite/commit/8fbd8045272e5cfdfa86518d8eeb92e8be1b1220), [`ed2a067`](https://github.com/LTplus-AG/ifc-lite/commit/ed2a067ca713b14cf0d9b658789d22f4c78c7731), [`aa73bb7`](https://github.com/LTplus-AG/ifc-lite/commit/aa73bb777ada7cec655621496401e4f8cf693a2f), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`1e09d1c`](https://github.com/LTplus-AG/ifc-lite/commit/1e09d1cec57a5c26e82b721a6451185c83c34eb2), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`f3efce7`](https://github.com/LTplus-AG/ifc-lite/commit/f3efce7382d9018a70740909a18ee87b043e5901), [`cabfd37`](https://github.com/LTplus-AG/ifc-lite/commit/cabfd3752d8dc221042990187669a5670be88df8), [`5a01e5a`](https://github.com/LTplus-AG/ifc-lite/commit/5a01e5abe220f21ae5233045c6e9cfc5aa37a4e3), [`49763b4`](https://github.com/LTplus-AG/ifc-lite/commit/49763b48cbc9a18d7bc8f090a3dcc1ca0dc718a2), [`7427343`](https://github.com/LTplus-AG/ifc-lite/commit/742734300487f78df8192dc6fd4126615b63b966), [`6110c0d`](https://github.com/LTplus-AG/ifc-lite/commit/6110c0d6bb0c1a96c4da4c056389ebc4dfe26631), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`b9c3aa1`](https://github.com/LTplus-AG/ifc-lite/commit/b9c3aa1b7da9b0c26742bacb6eb3c7c4b44ca80b), [`6af5d45`](https://github.com/LTplus-AG/ifc-lite/commit/6af5d455fec7cc5467fa565babd82be611242e02), [`6af5d45`](https://github.com/LTplus-AG/ifc-lite/commit/6af5d455fec7cc5467fa565babd82be611242e02), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f), [`591c593`](https://github.com/LTplus-AG/ifc-lite/commit/591c5938bdc4e8210c3b3158f22ecd78552bcdc2)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/parser@6.0.0
  - @ifc-lite/query@2.3.0
  - @ifc-lite/export@4.1.0
  - @ifc-lite/ids@1.16.1
  - @ifc-lite/create@2.3.0
  - @ifc-lite/mutations@2.2.0
  - @ifc-lite/ifcx@4.1.0
  - @ifc-lite/geometry@4.4.0
  - @ifc-lite/collab@0.7.0
  - @ifc-lite/sdk@4.1.0
  - @ifc-lite/clash@2.1.1
  - @ifc-lite/extensions@0.6.1

## 0.13.1

### Patch Changes

- [#4097](https://github.com/LTplus-AG/ifc-lite/pull/4097) [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Finish renaming the BCF "issues" language to "topics" across the app, docs, and package-facing text. Per the BCF-XML specification, `Topic` is the container element and `Issue` is only one `TopicType` value among several (Request, Comment, Error, Warning, Info); the previous patch fixed the BCF panel's own title, heading, empty-state copy, and topic-title placeholder, and left the rest of the product inconsistent.
  
  Remaining app-visible surfaces now fixed: the Analyze ribbon's "BCF issues" toggle button (a fourth site, alongside the command palette, main toolbar, and workspace-panel controls fixed previously), the compare panel's "Create BCF issue" affordance and "Issue for" header, the auto-created BCF project's default name (`<model>_Issues` → `<model>_Topics`, matching the BCF panel's own default), the landing-page hero animation's "Issue" step label, the MCP playground's BCF category blurb and example export path, and BCF-related copy across three in-app tours (`bcf`, `compare`, `clash`) — tour titles/descriptions plus five step titles/bodies.
  
  Docs updated to match: `docs/index.md`, `README.md`, `docs/guide/quickstart.md`, `docs/guide/bcf.md`, `docs/api/typescript.md`, and the CLI guide/reference's `bcf` examples (`--out topic.bcf`, `bcf list topics.bcf`), which also renamed the example filenames for consistency — they are illustrative only; the CLI has no default BCF filename.
  
  Also reworded now-inconsistent internal comments and JSDoc in the touched files, `@ifc-lite/bcf`'s package README and `createTopic` doc comment, `@ifc-lite/bcf-api`'s README, `@ifc-lite/sdk`'s `bim.bcf` namespace docs, `@ifc-lite/mcp`'s `bcf` tool docblock and fire-rating prompt template, and `@ifc-lite/sandbox`'s clash-to-BCF tool description — all comment/doc-only, no behavior change beyond the CLI's `bcf create` usage-message example (`--title "Issue"` → `--title "Missing door"`, matching the `--help` listing).
  
  Left deliberately unchanged: `bcfHelpers.tsx`'s `TOPIC_TYPES` list and every other real `TopicType` spec value (including the MCP `bcf` tool's `type` default and the sandbox playground's `topicType` default, both `'Issue'`), `ClashPanel`'s unrelated clash-detection "issues", GitHub issue-number references, and `registry.ts`'s `id: 'bcf'` panel key.
- Updated dependencies [[`8eb1c25`](https://github.com/LTplus-AG/ifc-lite/commit/8eb1c258fafc73bd9c83c7af95ba2feebf00fb34), [`49edb1e`](https://github.com/LTplus-AG/ifc-lite/commit/49edb1e62451fe48f799652b2ef95d0c980298d1), [`ad193bd`](https://github.com/LTplus-AG/ifc-lite/commit/ad193bd23fc97b2e7167d740c447ca87680c7c07), [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101), [`c6e4713`](https://github.com/LTplus-AG/ifc-lite/commit/c6e471329c1685e52277a8927da06c452756a4fd), [`a24b8cf`](https://github.com/LTplus-AG/ifc-lite/commit/a24b8cff9598e48c75c5f9fbebd036e72c09063e), [`90f4859`](https://github.com/LTplus-AG/ifc-lite/commit/90f4859b73f694114baec821721be498757b9c48), [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b), [`c7f59ce`](https://github.com/LTplus-AG/ifc-lite/commit/c7f59ce33c94d71a40db223d834cf236256a94f5), [`68c322f`](https://github.com/LTplus-AG/ifc-lite/commit/68c322f91195adcf5b206d020025e11824b80d08), [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914), [`165ee1f`](https://github.com/LTplus-AG/ifc-lite/commit/165ee1fa486f799f59531fe332cad6bf67bd3f10), [`86c8c47`](https://github.com/LTplus-AG/ifc-lite/commit/86c8c477d96845b6564562b4209bc96b1dac878b), [`86c8c47`](https://github.com/LTplus-AG/ifc-lite/commit/86c8c477d96845b6564562b4209bc96b1dac878b), [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914), [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914), [`faf2946`](https://github.com/LTplus-AG/ifc-lite/commit/faf294674d88050501c3f0737cae555555b9ea5b), [`202e291`](https://github.com/LTplus-AG/ifc-lite/commit/202e291a030f1b40b120a69cb221afd8eab90e0f), [`5cbe8aa`](https://github.com/LTplus-AG/ifc-lite/commit/5cbe8aac32ee1b8871357c7dcd9c1154161322d5)]:
  - @ifc-lite/bcf@3.0.1
  - @ifc-lite/sdk@4.0.2
  - @ifc-lite/parser@5.2.0
  - @ifc-lite/geometry@4.3.0
  - @ifc-lite/export@4.0.1
  - @ifc-lite/ids@1.16.0
  - @ifc-lite/mutations@2.1.0
  - @ifc-lite/query@2.2.0

## 0.13.0

### Minor Changes

- [#3515](https://github.com/LTplus-AG/ifc-lite/pull/3515) [`0a372b7`](https://github.com/LTplus-AG/ifc-lite/commit/0a372b7f3d6cce197ef3e4772267236b570a4447) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `count_entities({ group_by: 'material' })` and `materials_list` reporting every `IfcMaterialList`-associated entity as materialless.
  
  A `MaterialData` of type `MaterialList` carries no `name` at all — the individual material names live under `.materials[]`. Both tools read `mat?.name` directly, so any entity whose material association resolved to an `IfcMaterialList` was silently bucketed as `'(no material)'` / `'(unnamed)'` instead of under a real material name, even though `ifc-lite stats`'s `computeMaterialSummary` (`packages/cli/src/commands/stats-aggregation.ts`) already resolves that case from the list's first member.
  
  Both tools now go through a shared `materialDisplayName()` helper (`packages/mcp/src/tools/util.ts`) that falls back through `.materials[]`, `.layers[]`, `.profiles[]`, and `.constituents[]` in turn. Only the `.materials[]` leg matches the CLI, and the CLI checks it before `.name` rather than after; the other three legs go beyond `computeMaterialSummary`, which names a layer/profile/constituent set only when the set itself is named.
  
  The `ifc-lite://model/{id}/materials` resource, fixed one patch earlier with a private copy of the same fallback chain, now imports this helper and drops that copy. The two function bodies were byte-identical, so the resource's output does not change; what changes is that there is one implementation left to keep correct instead of two that nothing compared.
  
  Observable change: `count_entities` and `materials_list` now report a real material name for an entity whose material is an `IfcMaterialList`, or an `IfcMaterialLayerSet` / `IfcMaterialProfileSet` / `IfcMaterialConstituentSet` that carries no set-level name of its own. All of those previously landed in the `'(no material)'` / `'(unnamed)'` bucket, so callers reading the group keys see different keys and different counts for such models.
  
  The fallback picks one name per entity, not all of them: for an `IfcMaterialList` holding several materials it reports the first member only, as the CLI does. A model that assigns a multi-material list therefore still under-reports how many distinct materials are in use, and this fix does not change that.

- [#3725](https://github.com/LTplus-AG/ifc-lite/pull/3725) [`cbbb409`](https://github.com/LTplus-AG/ifc-lite/commit/cbbb4090e357abffd57a80f874721d916188ce08) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `quantity_diff`'s group-by-storey grouping chained `model.bim.storey(e.ref)?.name ?? '(none)'`, which only falls through on null/undefined. A storey whose `Name` is present but blank (`IFCBUILDINGSTOREY('...','',...)`) or whitespace-only short-circuited the chain and was used verbatim as the group key instead of falling through to `(none)`. Same defect family as [#3515](https://github.com/LTplus-AG/ifc-lite/issues/3515) / `materialFallbackName` (`material-naming.ts`).
  
  Also exports `isBlank`/`firstNonBlank` from `@ifc-lite/mcp/browser` (the browser-safe entrypoint already re-exports the node-free kernel other in-browser MCP consumers need) so the web playground's dispatcher can reuse the same blank/whitespace-name handling instead of duplicating it.

- [#3701](https://github.com/LTplus-AG/ifc-lite/pull/3701) [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `byType()`, shared by `ifc-lite query --type`, MCP's `query_entities`/`count_entities` and the viewer SDK, expanded a caller's type through a fixed nine-entry table that only aliased `*StandardCase`/`*ElementedCase` pairs. An abstract EXPRESS supertype (`IfcBuildingElement`, `IfcElement`, `IfcBuiltElement`) is never a literal STEP entity type, so that table had no row for it and the query silently answered zero on a model full of walls, slabs and columns.
  
  `@ifc-lite/data` gains `expandTypeNamesToDescendants`, a descendant-closure resolver over the bundled `ENTITIES_IFC2X3`/`ENTITIES_IFC4`/`ENTITIES_IFC4X3` tables, and `@ifc-lite/parser`'s `expandTypes` delegates to it. Both take the queried model's `schemaVersion`, and `validate`'s scanned type lists are computed per store for the same reason.
  
  Three things about the resolution are deliberate:
  
  - **It reads the file's own schema first, and the other tables only for spellings that schema does not have.** Three parts: (a) the descendants the file's own schema table declares; (b) plus names that table does not declare *at all* and that are descendants of the requested type in the table that does declare them, which is how an IFC4X3-headered file still carrying `IFCSLABSTANDARDCASE` is found (`entityIndex.byType` is keyed by the names a file contains, not by what its `FILE_SCHEMA` header claims, and re-headered files are common); (c) plus the two alias relations below. A name the file's own schema declares under a different parent is never added: buildingSMART re-parented entities between versions, so a plain union would answer `byType('IfcBuildingElement')` on an IFC4 file with reinforcing bars, `byType('IfcObject')` with the `IfcProject`, and `byType('IfcSystem')` on IFC2X3 with an `IfcZone`.
  - **Cross-schema renames and the aliased leaves resolve too.** `IfcBuildingElement` and `IfcBuiltElement` reach each other's subtypes, and `byType('IfcGeotechnicalStratum')` now finds `IfcSolidStratum`/`IfcVoidStratum`/`IfcWaterStratum`, which no bundled table declares.
  - **The expansion does not cross an `IfcRoot` branch.** Descending the whole hierarchy from `IfcRoot` or `IfcObjectDefinition` would answer with every rooted record in the file (property sets, relationships, type objects), which contradicts what the same backends answer for an unfiltered query and breaks `group_by: storey`. A type named explicitly is never gated, so `byType('IfcPropertySet')` still works.
  
  The expansion order is now the requested type followed by its descendants sorted, rather than depth-first traversal order: callers page these results with `offset`/`limit`, and traversal order would shift a caller's page whenever the generated schema tables were regenerated.
  
  `expandTypes` is a published export of `@ifc-lite/parser` and of `@ifc-lite/mcp/browser`, so its `schemaVersion` parameter is optional and `expandTypes(['IfcWall'])` still compiles. Omitted, it falls back to the union across the three bundled schemas, which finds every leaf spelling but cannot tell a re-parented entity from a real subtype. Passing the queried model's `store.schemaVersion` is what makes the answer exact, and every caller in this repository passes it.
  
  Those two packages are minor rather than patch. The signature is compatible, but the array a surviving export returns is not: `expandTypes(['IfcWall'])` answered `['IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCWALLELEMENTEDCASE']` and now answers `['IFCWALL', 'IFCWALLELEMENTEDCASE', 'IFCWALLSTANDARDCASE']`, and for an abstract supertype the set itself grows from empty to the whole closure. A consumer indexing into that array reads a different name at the same position. The old order cannot be kept — it was the nine-entry table's insertion order, and there is no table any more — so the release is labelled for what it does instead.
  
  IDS entity-facet matching is unchanged, per the buildingSMART IDS spec's no-automatic-inheritance rule (now cited in a code comment on `checkEntityFacet`).

### Patch Changes

- [#3704](https://github.com/LTplus-AG/ifc-lite/pull/3704) [`b0a6265`](https://github.com/LTplus-AG/ifc-lite/commit/b0a6265a804099b9cea7e55f26fc50825c1df07a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A model comparison did not carry an entity's classification (`IfcRelAssociatesClassification` -> `IfcClassificationReference`) in any channel at all: re-coding an element from one Uniclass group to another, with geometry and every property untouched, read as `unchanged` on `ifc-lite diff --by-content`, the MCP `model_diff` tool, and the viewer's compare panel alike — the same silent-drop shape [#1198](https://github.com/LTplus-AG/ifc-lite/issues/1198) fixed for quantity sets. `@ifc-lite/diff`'s `DataFingerprintInput` gains an optional `classifications` field (resolved reference labels, never entity references — an id is reassigned on every save), hashed the same way as the existing `materials` field: present only when the entity carries one, so an unclassified entity's fingerprint is unaffected, and exposed as its own `classification` component key for the content-matching collision guard. All three adapters now populate it.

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

- [#3494](https://github.com/LTplus-AG/ifc-lite/pull/3494) [`df878b3`](https://github.com/LTplus-AG/ifc-lite/commit/df878b36fa8cf62878f25d177a15163fec354139) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `get_entities_bulk` silently ignoring `include: ['attributes']` (its own documented default): the handler checked `include` for `properties`/`quantities`/`classifications`/`materials` but never `attributes`, so the full EXPRESS attribute list `get_entity` attaches for the same request never appeared in the bulk response — no error, just a quietly incomplete payload.

- [#3783](https://github.com/LTplus-AG/ifc-lite/pull/3783) [`c1390f3`](https://github.com/LTplus-AG/ifc-lite/commit/c1390f38e32f7a345a4f2651b8a3b6d849e56af6) Thanks [@louistrue](https://github.com/louistrue)! - Fix `bim.mutate.setProperty`/`setAttribute`/`deleteProperty` silently accepting a write to an entity that is not in the model.
  
  In the headless backends (`ifc-lite run`/`eval` and the MCP session), the write methods took the express id on faith. `MutablePropertyView` created the overlay entry for it, `bim.properties()`/`bim.property()` read that overlay back and reported the edit as made, and the STEP exporter — which only ever visits entities the effective model holds — dropped it with no diagnostic. A script with a stale or mistyped express id had no point in the round trip where the mistake showed up: the obvious defensive check, reading the property back, returned a confident "it worked".
  
  `createHeadlessMutateAdapter` now takes an `EntityRefCheck` and every write method throws when the reference does not name an entity. The check runs against the **effective** model (the source store plus this session's overlay), so an id handed back by `bim.store.addEntity` is accepted and a removed one is refused, and against the **model id** as well, because the write methods forward only the express id to the backend's single overlay and a foreign model id would otherwise land as an edit to the active model. The two are reported as different failures: a missing entity names the express id and the model, an unknown model id says so and lists the ids the backend does answer for, because in that case the entity usually exists and calling it missing sends the caller after the wrong problem.
  
  The MCP mutation tools (`entity_set_property`, `entity_delete_property`, `entity_set_attribute`, and `mutation_batch` through them) do not go through `bim.mutate.*` (they write into the backend's mutation view directly), so they took `express_id` on faith and answered "Queued" for an id the export then dropped. `entity_delete` had the same hole from the other end: deleting an id nothing holds answered success with `deleted: false`, which `mutation_batch` counted as a succeeded step. All four now run the same check first and return an `ENTITY_NOT_FOUND` result naming the express id and the model. `entity_create` is the one write tool not routed through it, since it has no id to check yet.
  
  `bim.store.addEntity` and the `bim.store.add*` element helpers now refuse an unknown model id too, instead of echoing it back on the ref they mint. A ref accepted by the creator and refused by the very next write is worse than either rule alone, since the entity is already created by the time the caller finds out.
  
  **Breaking (`@ifc-lite/sdk`):** `createHeadlessMutateAdapter` takes a second, required argument, `checkRef: EntityRefCheck` (a function returning `null` for a writable reference, or the reason it is not). The parameter is required rather than optional on purpose: a backend that forgot to pass it would otherwise go back to accepting phantom writes with nothing to say it had. A new export, `createEffectiveEntityCheck({ acceptedModelIds, hasSourceEntity, overlay })`, builds the check both headless backends use, so a host adapter does not have to rediscover that the base entity index is the wrong thing to ask.

- [#3725](https://github.com/LTplus-AG/ifc-lite/pull/3725) [`cbbb409`](https://github.com/LTplus-AG/ifc-lite/commit/cbbb4090e357abffd57a80f874721d916188ce08) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `materialFallbackName` (shared by `materials_list`, `count_entities` group_by material, `query_entities`'s per-entity material label, `viewer_get_selection`'s text summary, and the `materials` resource) chained its candidates with `??`, which only falls through on `null`/`undefined`. A material whose `Name` is present but blank (`IFCMATERIAL('',$,$)`), or whitespace-only (a real shape — see [#3714](https://github.com/LTplus-AG/ifc-lite/issues/3714)), short-circuited the chain and was returned verbatim instead of falling through to the next candidate or the caller's own `(unnamed)`/`(no material)` placeholder — a blank row in a material schedule instead of a labelled unknown. Every candidate in the chain, including the layer/profile/constituent `.find()` predicates, is now checked against a blank/whitespace-only test; the function still returns `undefined` (not a hardcoded placeholder) when every candidate is absent, so each caller's own wording still applies.

- [#3519](https://github.com/LTplus-AG/ifc-lite/pull/3519) [`32c5172`](https://github.com/LTplus-AG/ifc-lite/commit/32c51722003e58947c922507bfa7457050025114) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the `ifc-lite://model/{id}/materials` resource reporting every `IfcMaterialList`-associated entity as `'(unnamed)'`.
  
  `MaterialData.name` only exists for a plain `IfcMaterial` (and, when authored in the source file, a LayerSet/ProfileSet/ConstituentSet) — an `IfcMaterialList` never carries a list-level name at all, only `.materials[]` with the individual material names. `MaterialsProvider.read` read `mat.name` directly, so any entity whose material association resolved to an `IfcMaterialList` was silently bucketed under `'(unnamed)'` instead of its real material name(s).
  
  The resource now falls back through `.materials[]`, `.layers[]`, `.profiles[]`, and `.constituents[]` in turn. The CLI's `computeMaterialSummary` (`packages/cli/src/commands/stats-aggregation.ts`) already resolves the `IfcMaterialList` case from `.materials[0]`; the layer, profile and constituent fallbacks here go beyond what it does. Observable change: reading the `materials` resource for a model whose materials are assigned via `IfcMaterialList` (or an unnamed LayerSet/ProfileSet/ConstituentSet) now reports the real material names and counts instead of lumping those entities under `'(unnamed)'`.
  
  Note: this mirrors the same fix proposed for `count_entities`/`materials_list` in [#3515](https://github.com/LTplus-AG/ifc-lite/issues/3515) (open at the time of this patch). Once that PR's shared `materialDisplayName()` helper (`packages/mcp/src/tools/util.ts`) lands, this resource's local fallback should be replaced with it rather than kept as a second copy of the same logic.

- [#3703](https://github.com/LTplus-AG/ifc-lite/pull/3703) [`b964918`](https://github.com/LTplus-AG/ifc-lite/commit/b964918c53992b18ea3fc29be540e1ab28470371) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bcf_topic_list`'s `status` filter using an exact, case-sensitive match against `topicStatus`. BCF status strings are conventionally Title Case (`'Open'`, `'Closed'`), but nothing tells a calling agent that, and a differently-cased filter (e.g. `'open'`) silently returned zero topics — indistinguishable from "there really are none". `@ifc-lite/bcf`'s own `computeMarkers3D` already lowercases both sides for its status filter; `bcf_topic_list` now matches that.

- [#3785](https://github.com/LTplus-AG/ifc-lite/pull/3785) [`a4a498b`](https://github.com/LTplus-AG/ifc-lite/commit/a4a498bcb84c927862ea5ffcd865465e4c3a1a5f) Thanks [@louistrue](https://github.com/louistrue)! - `count_entities` now counts BIM products on every grouping, the same universe `query_entities` returns and the CLI's `query --count` / `query --group-by type` use ([#3765](https://github.com/LTplus-AG/ifc-lite/issues/3765)). The ungrouped total and `group_by: 'type'` folded `store.entityIndex.byType` instead — every raw STEP record, so `IfcCartesianPoint`, `IfcPolyLoop` and `IfcPropertySingleValue` lines were counted as entities — while `group_by: 'storey'` and `group_by: 'material'` walked `bim.query()`. On `AC20-FZK-Haus.ifc` the same tool answered 44,249 by type and 128 by storey, and 128 is what the CLI and MCP's own `query_entities` report.
  
  **This is a behaviour change to the numbers `count_entities` returns.** An agent that read the ungrouped total as "how big is this file" now gets the product count. The raw STEP record count is unchanged and still available from `model_info` and `model_audit`, which are file-statistics tools (the MCP analogue of `ifc-lite info`) and keep `foldedTypeCounts`. The tool's description now says which universe it counts and points at `model_info` for the other one.
  
  `type` filtering, subtype expansion and the IfcPascalCase group keys are unchanged; the group keys now come from `EntityData.type`, the same field `query_entities` reports. A test asserts the three groupings and the ungrouped total agree with `query_entities` on the same fixture.
  
  The web playground's `count_entities` handler (`apps/viewer/src/components/mcp/playground-dispatcher.ts`) is a second implementation, not a caller of the one above — it re-executes the same tool client-side so the browser chat surface can run MCP tools without a server round-trip. Its `group_by: 'type'` branch had the identical bug (folding `store.entityIndex.byType`) and is fixed the same way, so the playground now agrees with the installed MCP server on the same model ([#3785](https://github.com/LTplus-AG/ifc-lite/issues/3785) review).

- [#3644](https://github.com/LTplus-AG/ifc-lite/pull/3644) [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `model_diff` reporting a re-exported model as `modified · data` on every measure-propertied element when only the project's declared length/area/volume unit changed — the same fix as `@ifc-lite/cli`'s `ifc-lite diff --by-content`, applied to both the stored-entity and the overlay-created (`entity_create`) fingerprint paths, which this server's adapter is a documented byte-for-byte twin of.

- [#3549](https://github.com/LTplus-AG/ifc-lite/pull/3549) [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `model_diff` reporting a `Qto_` `IfcElementQuantity` (Length/Area/Volume) as `modified` when a model is re-authored in a different project length unit but no physical quantity actually changed — the same false positive `[#3458](https://github.com/LTplus-AG/ifc-lite/issues/3458)`-adjacent fix closed on the CLI's `ifc-lite diff` (see the `@ifc-lite/cli` changeset). `buildModelFingerprints`' `buildDataInput`/`createdFingerprint` now scale a Qto_ value to base SI with `quantitySiScale` (`@ifc-lite/parser`) before rounding and hashing, for both a stored and an overlay-queued quantity, keeping this adapter's fingerprints identical to the CLI's — the invariant `diff-fingerprints.test.ts`'s parity suite enforces.

- [#3513](https://github.com/LTplus-AG/ifc-lite/pull/3513) [`f326aa0`](https://github.com/LTplus-AG/ifc-lite/commit/f326aa03fd263b15b8188767520085fe635bf430) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `verifyLayerAgainstClaims` (publish-time scope verification for draft layers) now derives a `model.mutate:children` / `model.mutate:inherits` op when a published layer's node only changes its `children` or `inherits` slots, matching the CLI's `deriveScopeOps`. Previously `deriveLayerDescriptors` only walked a node's `attributes`, so a layer that reparented an entity (or changed its type inheritance) without touching any Pset/attribute produced zero ops and verified as in-scope under any claim, including one that covered nothing at all — a pure structural edit could bypass scope enforcement entirely. No shipped entry point produces such a layer today: `verifyLayerAgainstClaims` has one caller, `publish_layer`, and the only writer of the layer workspace is `draft_apply_ops`, which exposes no op that writes `children`/`inherits`. So this is a guard against a layer reaching the verifier from somewhere that does not exist yet, not the closing of a reachable bypass.

- [#3408](https://github.com/LTplus-AG/ifc-lite/pull/3408) [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `viewer_isolate` (and the same gap in `viewer_hide`/`viewer_show`/`viewer_colorize`) resolving a `global_id`/`global_ids`/`express_id`/`express_ids` selector by direct lookup only, with no `IfcRelAggregates` expansion. An `IfcElementAssembly` (or any other decomposition container — a wall's `IfcBuildingElementPart`s, a stair used as a container, …) carries no mesh of its own; its parts do. `packages/viewer`'s renderer keys every color/visibility override off actually-rendered mesh ids, so an unexpanded container id in `viewer_isolate` matched nothing, and every rendered entity got dimmed to near-invisible — isolating a geometry-less assembly appeared to blank the whole model. `viewer_hide`/`viewer_show`/`viewer_colorize` had the quieter version of the same bug: a silent no-op on the container id.
  
  `packages/mcp`'s viewer tools now expand any ref with `IfcRelAggregates` children into itself plus every decomposition descendant before it reaches the viewer. A plain element id with no decomposition children passes through unchanged.
  
  `@ifc-lite/data` gains `getAggregatedChildren` and `collectAggregatedDescendants`, the `IfcRelAggregates` traversal this expansion is built on — moved out of `apps/viewer`'s `utils/aggregation.ts` (which re-exports them under their existing names) so both that app and `packages/mcp` share one traversal instead of each carrying its own copy.

- [#3410](https://github.com/LTplus-AG/ifc-lite/pull/3410) [`f41116a`](https://github.com/LTplus-AG/ifc-lite/commit/f41116af2bc41b349053c0eeeff7a276e0915879) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `viewer_fly_to` resolving a `global_id`/`global_ids`/`express_id`/`express_ids` selector by direct lookup only, with no `IfcRelAggregates` expansion — the same gap already fixed in `viewer_isolate`/`viewer_hide`/`viewer_show`/`viewer_colorize`. An `IfcElementAssembly` (or any other decomposition container) carries no mesh of its own; its parts do. `packages/viewer`'s renderer computes the fly-to camera target's bounding box only from actually-rendered mesh ids, so an unexpanded container id matched nothing and the camera silently did not move.
  
  `viewer_fly_to` now expands any ref with `IfcRelAggregates` children into itself plus every decomposition descendant before it reaches the viewer, using the same `expandAssemblyRefs` helper as the other viewer tools. A plain element id with no decomposition children passes through unchanged.

- [#3532](https://github.com/LTplus-AG/ifc-lite/pull/3532) [`fc40d01`](https://github.com/LTplus-AG/ifc-lite/commit/fc40d013a739c8921aa9cd8d7d56644a6c18af6c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `viewer_get_selection`'s text summary silently dropping the "Materials:" line for a selected entity whose material association resolves to an unnamed `IfcMaterialProfileSet` or `IfcMaterialConstituentSet`.
  
  The formatting chain in `viewer.ts` checked `.layers[]` and `.materials[]` (the `IfcMaterialList` case fixed for the `materials` resource in [#3519](https://github.com/LTplus-AG/ifc-lite/issues/3519)) before falling back to a single `mat.name ?? mat.materialName` check. A `MaterialProfileSet`/`ConstituentSet` with no set-level `Name` has neither of those, so the whole line disappeared instead of naming the member material(s) — worse than the `IfcMaterialList` case, which at least listed member names.
  
  Extracted the formatting into a new sibling module (`packages/mcp/src/tools/material-summary.ts`, `viewer.ts` sits at its module-size budget) that lists every multi-material shape (`.layers[]`, `.profiles[]`, `.constituents[]`, `.materials[]`) by member name, falling back to the set-level `Name` when the members name nothing at all (`IfcMaterialProfile.Material` is optional, so an all-unnamed set is valid IFC and its `Name` says more than a row of `?` placeholders), and reusing a new shared `materialFallbackName()` helper (`packages/mcp/src/material-naming.ts`, lifted out of `providers.ts`'s local copy from [#3519](https://github.com/LTplus-AG/ifc-lite/issues/3519)) for that last fallback. Once [#3515](https://github.com/LTplus-AG/ifc-lite/issues/3515)'s proposed `materialDisplayName()` lands in `packages/mcp/src/tools/util.ts`, this local helper should be replaced with it.

- [#3861](https://github.com/LTplus-AG/ifc-lite/pull/3861) [`adc5fab`](https://github.com/LTplus-AG/ifc-lite/commit/adc5fab7fe9208019dccf890589fb5fa5637ea63) Thanks [@louistrue](https://github.com/louistrue)! - Fix `hide()`, `show()`, `colorize()`, `colorizeAll()` and `resetColors()` doing nothing when given a geometry-less `IfcElementAssembly`, over both the SDK and the embed's postMessage bridge ([#3338](https://github.com/LTplus-AG/ifc-lite/issues/3338)).
  
  Isolation already expanded such an id to its `IfcRelAggregates` parts. Its sibling channels did not, and they fail the same way for the same reason: the renderer matches `hiddenEntities` and the mesh colour map against ids it saw on a MESH, and an assembly carries no mesh of its own. So `hide([assemblyRef])` left every part visible, `colorize([assemblyRef], red)` repainted nothing, and both reported success. The embed bridge's `HIDE`, `SHOW` and `SET_COLORS` commands had the identical gap.
  
  All of them now route through the shared expansion policy, which moved from `lib/isolation/resolveIsolationIds.ts` to `lib/presentation/resolvePresentationIds.ts`. The old name was part of the problem: a `hide` handler author reading "isolation ids" concludes the module is not theirs and hand-rolls the id list, which is exactly the "one call site every channel must remember to use" failure [#3338](https://github.com/LTplus-AG/ifc-lite/issues/3338) is about. The colour channel gets `resolvePresentationColorMap`, which keeps each id paired with its own colour, calls the resolver once per distinct colour rather than once per id, and lets an explicitly named part outrank the colour it would inherit as some assembly's part.
  
  On the MCP side the same expansion moved from the five viewer tools that each remembered to call it into the one `resolveTargetRefs` they all share, so a sixth tool gets it by construction. No behaviour change there.
  
  One consequence worth knowing when scripting: because `colorize` now paints an assembly's parts, `resetColors([assemblyRef])` clears those parts' colours whoever set them — including a colour an earlier, independent `colorize([partRef])` applied. The adapter keeps a flat id-to-colour map with no record of which call wrote each entry, so it cannot tell the two apart. Reset by part rather than by assembly where that matters.

- [#3782](https://github.com/LTplus-AG/ifc-lite/pull/3782) [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5) Thanks [@louistrue](https://github.com/louistrue)! - Fix `RelationshipGraphBuilder.addEdge` double-counting a relationship that a file declares twice.
  
  Nothing in EXPRESS forbids two `IfcRel*` instances from naming the same (relating, related) pair — two `IfcRelContainedInSpatialStructure` records can re-relate the same element to the same storey, and `IfcRelDefinesByProperties` carries only a `NoRelatedTypeObject` WHERE rule. The builder pushed both edges, so every consumer that walks the raw edge list saw the target twice: `store.spatialHierarchy.byStorey` listed the element twice, the viewer's generated schedule reported one product too many, and `SpatialHierarchy.parquet` emitted a duplicate row (which a `GROUP BY` in an external BI tool inherits).
  
  `addEdge` now folds a repeat of a `(source, target, type)` triple into the surviving edge instead of dropping it: the first instance's express id becomes `relationshipId`, later repeats are kept on `shadowedRelationshipIds`. Edges that differ in source, target, or type are untouched. The parser's on-demand property/quantity/classification/document maps — which a query reads in preference to the graph — now dedup the same way, so a redundant `IfcRel*` no longer duplicates a pset, qset, classification, or document either. `onDemandMaterialMap` is deliberately left as-is: `buildMaterialUsageIndex` already dedupes per (material, entity) downstream via its own `seenPerMaterial` set, a contract pinned by `material-fraction-and-associations.test.ts` (`onDemandMaterialMap.get(100)` for two redundant `IfcRelAssociatesMaterial` records is expected to equal `[300, 300, 999]`, not `[300, 999]`) — deduping upstream too would duplicate that work, not fix a gap.
  
  `shadowedRelationshipIds` is stored on the wire as three small, Transferable typed arrays (`shadowedEdgeIndex`/`shadowedGroupOffsets`/`shadowedRelIds`) rather than one slot per edge, because the obvious dense shape structured-clones (instead of transferring) across the parser worker boundary — measured +1.2s / +190MB on a 12M-edge model for a field that's empty on almost every edge. The fields are optional on `RelationshipEdges`/`RelationshipEdgesColumns`: absent entirely on a graph that tracks no duplicates, read via `?.`.
  
  Four places needed the extra ids, not just the deduped edge itself:
  - `related()` in both the CLI and MCP backends now treats a connection as alive as long as any one of `relationshipId` or `shadowedRelationshipIds` still exists (via a shared `edgeSurvives` helper), so deleting the surviving `IfcRel*` doesn't erase a connection a sibling instance still names.
  - `getRelationshipsBetween` reports `shadowedRelationshipIds` on each `RelationshipInfo`.
  - `Relationships.parquet` and the DuckDB `relationships` table (via a shared `flattenRelationshipEdges` helper) and the anonymized-subset exporter's `collectRelatedEntities` all emit one row/closure entry per shadowed id too, not just the survivor — each is a real STEP record in the source file.
  - The on-disk model cache (`@ifc-lite/cache`, FORMAT_VERSION 17 -> 18) persists the shadowed-id columns, so a model reloaded from cache gets the same delete-then-query behavior as a fresh parse. A v17 cache entry (written before this change) is read as having no shadowed ids rather than being treated as corrupt — matches the pre-fix in-memory behaviour exactly, since those graphs never tracked them either — and the cache lookup key already embeds `FORMAT_VERSION`, so an old entry simply misses and re-parses on next load.
  
  `Relationships.parquet` also drops a row whose own `IfcRel*` record has been deleted through the overlay, not only rows whose source or target endpoint was — an `IfcRel*` line is a row in `Entities.parquet` too, so a `RelId` for a deleted one was a dangling reference. Because each shadowed id is its own row, a deleted survivor drops while a live sibling keeps the connection, matching `edgeSurvives`.
  
  One consequence to note: `Relationships.parquet` is still built from the deduped graph, so a redundant second `IfcRel*` instance appears as its own row again (via `shadowedRelationshipIds`) rather than being silently dropped — every `IfcRel*` record that backs a surviving edge appears at least once, including deduplicated duplicates. (Not a 1:1 row-to-record count: a deleted endpoint still drops rows, and one `IfcRel*` with N `RelatedObjects` has always produced N rows, one per target — unchanged by this fix.)

- [#3541](https://github.com/LTplus-AG/ifc-lite/pull/3541) [`cfee9b2`](https://github.com/LTplus-AG/ifc-lite/commit/cfee9b28f5e6bec2040a29cbf7917be4696f407e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `query --where` (and `query_entities`'s `property` filter over MCP) tested only the first same-named property or quantity set, so an entity was wrongly excluded when the value it should have matched lived on a later same-named set ([#3490](https://github.com/LTplus-AG/ifc-lite/issues/3490)) — two `IfcPropertySet`/`IfcElementQuantity` entities sharing one name is legitimate (e.g. one from the type definition, one from the occurrence).
  
  A filter is a predicate over the entity, so it now passes when ANY same-named set satisfies the operator, not just the first one found — uniformly across every operator, `!=` included. `@ifc-lite/query` adds `findAllPropertiesInSets`/`findAllQuantitiesInSets` (alongside the existing first-match `findPropertyInSets`/`findQuantityInSets`, which stay correct for value extraction — export, aggregation, display); `@ifc-lite/cli`'s `query --where` and the shared `HeadlessBackend.query.entities()` filter, and `@ifc-lite/mcp`'s `query_entities` filter, all switch to the any-match lookup. The viewer SDK's `entities()` filter now matches a property/quantity in ANY same-named set, not only the first.
- Updated dependencies [[`1f657d5`](https://github.com/LTplus-AG/ifc-lite/commit/1f657d5e7f82de890b27b10bc1b7c40d8d31203e), [`44a3c95`](https://github.com/LTplus-AG/ifc-lite/commit/44a3c95ac99c46d5eb800c3ff067477329d7bca9), [`8bdb7fe`](https://github.com/LTplus-AG/ifc-lite/commit/8bdb7fef31b8fafd9341bdc59725cacb8983195e), [`b02da88`](https://github.com/LTplus-AG/ifc-lite/commit/b02da889d60f720f1b4a868b48be12a95027f6e6), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`3284390`](https://github.com/LTplus-AG/ifc-lite/commit/328439014322dafaecb1bc930cd66ce5192c3c74), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`1d51937`](https://github.com/LTplus-AG/ifc-lite/commit/1d519376392e405645166761cc537bfbed9083cf), [`18e4de8`](https://github.com/LTplus-AG/ifc-lite/commit/18e4de865884d3126f478a9081cf56178fefcd00), [`80398a9`](https://github.com/LTplus-AG/ifc-lite/commit/80398a944093e3607944c70803b82d64fc372cba), [`9e45546`](https://github.com/LTplus-AG/ifc-lite/commit/9e455460f81f4bd463ef65116cbd89000e5539f7), [`06f81fe`](https://github.com/LTplus-AG/ifc-lite/commit/06f81fe10ba35a5b8edc7848017017f1f4d045ea), [`3e117c2`](https://github.com/LTplus-AG/ifc-lite/commit/3e117c249e792362ee5ec7eb722cf400ee18940a), [`f98e601`](https://github.com/LTplus-AG/ifc-lite/commit/f98e601e5efc749088949665e41efd44f1b889c4), [`56a0e01`](https://github.com/LTplus-AG/ifc-lite/commit/56a0e0112a22f58ac779534427781500c2256826), [`c5da727`](https://github.com/LTplus-AG/ifc-lite/commit/c5da72799a1832d7040942fa621c50973896b7fd), [`53a92b1`](https://github.com/LTplus-AG/ifc-lite/commit/53a92b1f7cc5770f164dc4867fc2adc33470e245), [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`36719c2`](https://github.com/LTplus-AG/ifc-lite/commit/36719c22f2cbd6027d8afc73c660cda5c994fdf4), [`b9c8fdf`](https://github.com/LTplus-AG/ifc-lite/commit/b9c8fdfbc5e224003fa2094f7b9703aa71600dbf), [`793fce2`](https://github.com/LTplus-AG/ifc-lite/commit/793fce217039f11d6b74f898daed03f48c33809d), [`b0a6265`](https://github.com/LTplus-AG/ifc-lite/commit/b0a6265a804099b9cea7e55f26fc50825c1df07a), [`eb142e0`](https://github.com/LTplus-AG/ifc-lite/commit/eb142e00bc8ad1d6c699ea42fdbc35a9281d8133), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9), [`10b45b5`](https://github.com/LTplus-AG/ifc-lite/commit/10b45b571e2c2832bd938bb2a89e6d85d80aed5d), [`3efe762`](https://github.com/LTplus-AG/ifc-lite/commit/3efe762a993897fc3ddc029a8de1e5914e27df3f), [`e8682d5`](https://github.com/LTplus-AG/ifc-lite/commit/e8682d5add8bf0fb08c6cafcfbdf3b6784e3b47e), [`d08e420`](https://github.com/LTplus-AG/ifc-lite/commit/d08e420c9f39e9c0427aba47966cc6acf12642cc), [`b264887`](https://github.com/LTplus-AG/ifc-lite/commit/b26488758f481c489e7f596568adfe237dd444da), [`62399a4`](https://github.com/LTplus-AG/ifc-lite/commit/62399a456661d3db7dd3f86f01a26f4fe8ca594c), [`140a6d8`](https://github.com/LTplus-AG/ifc-lite/commit/140a6d8541224341835c98028dc75e6a5ccd605d), [`5f44fec`](https://github.com/LTplus-AG/ifc-lite/commit/5f44fec2630bff04fde00dac0eeeb520854dcde1), [`49581d6`](https://github.com/LTplus-AG/ifc-lite/commit/49581d6f3a622d34f677661651c778a36a01e88b), [`e09b5c3`](https://github.com/LTplus-AG/ifc-lite/commit/e09b5c364138d56816e45452622078e951e051ee), [`5297514`](https://github.com/LTplus-AG/ifc-lite/commit/52975142846390bb1eb12b723d53c0e275289a90), [`f76b3a1`](https://github.com/LTplus-AG/ifc-lite/commit/f76b3a1fe729acbf8fea40766ba8d068721f09df), [`6aa2b76`](https://github.com/LTplus-AG/ifc-lite/commit/6aa2b76d4a988e7ee1fd6bcad7c46a41650704b3), [`9ffdb35`](https://github.com/LTplus-AG/ifc-lite/commit/9ffdb35a9282adf3334a8df26f4a3c80f7f41582), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2), [`c1390f3`](https://github.com/LTplus-AG/ifc-lite/commit/c1390f38e32f7a345a4f2651b8a3b6d849e56af6), [`5dbc51d`](https://github.com/LTplus-AG/ifc-lite/commit/5dbc51d053b3a5d7ffa833374215c336c60548cc), [`abae27b`](https://github.com/LTplus-AG/ifc-lite/commit/abae27b5a08c3c5c8a706d144f3f5a08de096d93), [`2329b20`](https://github.com/LTplus-AG/ifc-lite/commit/2329b20506160171da97af7d4dd0cd76ab85f13f), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`15d6d96`](https://github.com/LTplus-AG/ifc-lite/commit/15d6d96adbc4b36a3f787c2d111aaa199403193e), [`32104cb`](https://github.com/LTplus-AG/ifc-lite/commit/32104cbb5c59ea7af0b7b69d27fce15d17627723), [`f7a17ca`](https://github.com/LTplus-AG/ifc-lite/commit/f7a17ca6bedff238ac22315278657801ac41ede0), [`233da61`](https://github.com/LTplus-AG/ifc-lite/commit/233da6172abd3f79cbcde6e827e503fe8eb3ac3e), [`15d6d96`](https://github.com/LTplus-AG/ifc-lite/commit/15d6d96adbc4b36a3f787c2d111aaa199403193e), [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76), [`d46732e`](https://github.com/LTplus-AG/ifc-lite/commit/d46732ec22638a5391aa2c04f473795a12c4ab55), [`7f670f9`](https://github.com/LTplus-AG/ifc-lite/commit/7f670f934d52f789ef7800badb3bb74bad56681c), [`cebcb21`](https://github.com/LTplus-AG/ifc-lite/commit/cebcb2133ef672e9199ee2f158578499d449d9e0), [`e986c81`](https://github.com/LTplus-AG/ifc-lite/commit/e986c81bf6d28fec57f1953fa53bf315dbd80a3a), [`8c181c9`](https://github.com/LTplus-AG/ifc-lite/commit/8c181c99f91964402ad352aead36d9619af5b427), [`6e48c4c`](https://github.com/LTplus-AG/ifc-lite/commit/6e48c4c5f441e8a42e4cc55440cf747ad8679f0a), [`8f08715`](https://github.com/LTplus-AG/ifc-lite/commit/8f087158a662a02c01a21dd2546fb863bb24e665), [`9b709c5`](https://github.com/LTplus-AG/ifc-lite/commit/9b709c51480fbabb68167aa4892f7e4c87b0e4e6), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76), [`843aefb`](https://github.com/LTplus-AG/ifc-lite/commit/843aefb9333ae1ad2af24a26fdec889b83de48ed), [`b777dbb`](https://github.com/LTplus-AG/ifc-lite/commit/b777dbb085d70f7f56c15c50b48e3c8e57c889a7), [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c), [`ea81645`](https://github.com/LTplus-AG/ifc-lite/commit/ea81645f7cd47d9e62718a6687f9e780794c2aa2), [`96d8f41`](https://github.com/LTplus-AG/ifc-lite/commit/96d8f4126073250e079d7cdc8f77b409e70400e7), [`c6ffda4`](https://github.com/LTplus-AG/ifc-lite/commit/c6ffda4789099a45fafdb5fe237c33c6edd9884c), [`3b266b9`](https://github.com/LTplus-AG/ifc-lite/commit/3b266b99dac5e384c48a410df7074803b01ef20f), [`d2fb0e4`](https://github.com/LTplus-AG/ifc-lite/commit/d2fb0e4121ccd19f326837ea574b189ee2a5f6c8), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`c78ce8c`](https://github.com/LTplus-AG/ifc-lite/commit/c78ce8c3f1da3b8b2c6fa0f982595adc8c48b7d6), [`4246aaa`](https://github.com/LTplus-AG/ifc-lite/commit/4246aaa2035124dbe827827155dbbac2851fda4e), [`eb3000a`](https://github.com/LTplus-AG/ifc-lite/commit/eb3000aa21f13528bb75861f0f810bfc93c91fcc), [`b45180b`](https://github.com/LTplus-AG/ifc-lite/commit/b45180b7821014c1be6835201fa7a45b528c6377), [`a3d5a3a`](https://github.com/LTplus-AG/ifc-lite/commit/a3d5a3a23b6638a4cc68d9bb0da55035d4176bd0), [`858b75a`](https://github.com/LTplus-AG/ifc-lite/commit/858b75a0ef5636098452a2297277767efdc956a2), [`19f1312`](https://github.com/LTplus-AG/ifc-lite/commit/19f13120a05cd3a3b729eeaf5550cff71b7506d9), [`82c77c1`](https://github.com/LTplus-AG/ifc-lite/commit/82c77c118d5a4be8e5ee5b7f7e0648514e9fb74e), [`b7efeac`](https://github.com/LTplus-AG/ifc-lite/commit/b7efeac2195908729d1bf571839e2607f43c8ff7), [`4735f1c`](https://github.com/LTplus-AG/ifc-lite/commit/4735f1cbb6635016e83c7890f670e615bbdc48c3), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`f1a006a`](https://github.com/LTplus-AG/ifc-lite/commit/f1a006af952dd670c6486cdb4ef0e8e1e0e280d7), [`4c00738`](https://github.com/LTplus-AG/ifc-lite/commit/4c007381bf14b3a4885adfea9b921beb105a8cc3), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`afa717b`](https://github.com/LTplus-AG/ifc-lite/commit/afa717bcf6041ad34085626fcfac321207ce4b81), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`fdac473`](https://github.com/LTplus-AG/ifc-lite/commit/fdac4734ce04758d2cd12b365f8b6de624713de6), [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`a21f271`](https://github.com/LTplus-AG/ifc-lite/commit/a21f2718e93cd6bb432591ab006a9ecbb0cb648d), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`9368b2d`](https://github.com/LTplus-AG/ifc-lite/commit/9368b2dcdc8df61afe790e671de95317e0418c21), [`2c84b15`](https://github.com/LTplus-AG/ifc-lite/commit/2c84b15526456ad57ba93a77f669208174efbed3), [`3cd1647`](https://github.com/LTplus-AG/ifc-lite/commit/3cd1647a2918ac27b903cb82bc797c2d2b288ac3), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`dc8198c`](https://github.com/LTplus-AG/ifc-lite/commit/dc8198ce3f9b9be4b2420dce90343822e0079465), [`b331b49`](https://github.com/LTplus-AG/ifc-lite/commit/b331b4921ff0927ee18bb78f00d2bb6e496219d8), [`de3c82d`](https://github.com/LTplus-AG/ifc-lite/commit/de3c82d03047737fc4b870477b2cc0b61ffc56dc), [`cb9dad2`](https://github.com/LTplus-AG/ifc-lite/commit/cb9dad2df38f1796ab8cb6eefe881ad795876cc9), [`c65ec91`](https://github.com/LTplus-AG/ifc-lite/commit/c65ec91b411754b73c6317455873f771a15ba9f7), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`3460785`](https://github.com/LTplus-AG/ifc-lite/commit/3460785652f251f3161aa8dd6f1d247750df2715), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`b135862`](https://github.com/LTplus-AG/ifc-lite/commit/b1358623210867daba42ff56e97ff05733bff646), [`0add82c`](https://github.com/LTplus-AG/ifc-lite/commit/0add82cb1692f98528f6d9d5f6be5e99a46bfed1), [`3ef0460`](https://github.com/LTplus-AG/ifc-lite/commit/3ef0460d3bea57ea7e3257289c87dc1d0311e502), [`d401b85`](https://github.com/LTplus-AG/ifc-lite/commit/d401b85a59b30a4223e291f6388800499a47954b), [`d401b85`](https://github.com/LTplus-AG/ifc-lite/commit/d401b85a59b30a4223e291f6388800499a47954b), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0), [`2edd144`](https://github.com/LTplus-AG/ifc-lite/commit/2edd14432999ceeed4c0bb0baf6b2000c1c5b041), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`f76b3a1`](https://github.com/LTplus-AG/ifc-lite/commit/f76b3a1fe729acbf8fea40766ba8d068721f09df), [`3ccb417`](https://github.com/LTplus-AG/ifc-lite/commit/3ccb4176f3a61a227bcfc302c3e0b1fb43a6f0ec), [`7eaed2a`](https://github.com/LTplus-AG/ifc-lite/commit/7eaed2a98a8cd60bd402c0a9d79940739eabb331), [`a99ecd9`](https://github.com/LTplus-AG/ifc-lite/commit/a99ecd9998dada941dc66e8bcc85ce3864b44065), [`cfee9b2`](https://github.com/LTplus-AG/ifc-lite/commit/cfee9b28f5e6bec2040a29cbf7917be4696f407e), [`ff292b6`](https://github.com/LTplus-AG/ifc-lite/commit/ff292b685a7c663ef3e79928a754667bb919066a), [`2b87396`](https://github.com/LTplus-AG/ifc-lite/commit/2b87396553df0f3c11a930e3dae8b8600d70a23f)]:
  - @ifc-lite/export@4.0.0
  - @ifc-lite/parser@5.0.0
  - @ifc-lite/bcf@3.0.0
  - @ifc-lite/clash@2.0.0
  - @ifc-lite/sdk@4.0.0
  - @ifc-lite/collab@0.6.1
  - @ifc-lite/data@4.0.0
  - @ifc-lite/create@2.2.1
  - @ifc-lite/mutations@2.0.0
  - @ifc-lite/diff@0.8.0
  - @ifc-lite/query@2.1.0
  - @ifc-lite/geometry@4.2.0
  - @ifc-lite/ids@1.15.53
  - @ifc-lite/ifcx@4.0.0
  - @ifc-lite/extensions@0.6.0
  - @ifc-lite/merge@0.4.5
  - @ifc-lite/viewer-core@0.2.15

## 0.12.0

### Minor Changes

- [#3088](https://github.com/LTplus-AG/ifc-lite/pull/3088) [`93b450c`](https://github.com/LTplus-AG/ifc-lite/commit/93b450c1cc0c3cee811625989edb82cf522c70c4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Four places where two things had to agree and nothing made them.
  
  **BCF `<Component>` read back none of what it wrote.** BCF 2.1 and 3.0 both model `OriginatingSystem` and `AuthoringToolId` as child ELEMENTS of `<Component>` — only `IfcGuid` is an attribute. `writeComponent` emits the element form and its docstring says so; `parseComponent` matched `AuthoringToolId="…"` and `OriginatingSystem="…"` as attributes, which the element form never produces. Both fields were dropped from every archive read, whether ifc-lite wrote it or another tool did. Worse, the guard `if (!ifcGuidMatch && !authoringToolIdMatch) return undefined` used a match that could never fire, so a component identified only by its authoring-tool id — legal, `IfcGuid` is optional — was discarded whole rather than losing one field.
  
  The existing writer tests could not see it: no fixture set either field, so the reader's `undefined` looked like a faithful round-trip of an empty input rather than a dropped value. A writer and a reader that only ever meet each other agree with each other, not with the format. The reader now reads the element form (unescaping entities, like every other element it parses) and still accepts the attribute spelling as a fallback, so files from tools that emit the non-spec form keep working.
  
  **`ifc-lite clash`'s "Top 20" was not the top 20.** The engine returns `result.clashes` in `byKeyThenRule` grouping order. Both cap sites sliced that directly — `slice(0, 20)` for the human summary, `slice(0, 1000)` for `--json` — under a header reading `Top N of M clashes`, so on any run above the cap the deepest penetrations could sit past the cut and never be printed. `@ifc-lite/clash` has exported `sortClashes(clashes, 'distance')` for this the whole time, and the viewer's clash panel uses it; the MCP `clash_check` tool had independently hit the same problem and grown a local copy of the sort, minus the deterministic id tie-break. All three now call the one helper, so "top N" means the same N rows on every surface and equal-distance rows stop reshuffling between runs.
  
  **`ifc-lite mcp --allow-origin <origin>` loaded the origin as a model file.** The standalone `ifc-lite-mcp` binary reads a flag and consumes its value in one branch, so it cannot disagree with itself. The `ifc-lite mcp` subcommand only needs to know WHICH flags carry a value, so it can skip them while collecting positional `.ifc` paths — and it kept a hand-written copy of that list. The copy drifted: `--allow-origin` reached the binary and never the list, so the subcommand skipped the flag, failed to skip the origin after it, and called `resolve('https://…')` as a model path. The flag tables now live in `@ifc-lite/mcp/cli-args` next to the binary's parser, which a test drives against them, and the subcommand imports them. Flags the subcommand cannot act on (`--allow-origin`, `--federate`) are now reported on stderr instead of silently appearing to work. `parseArgs` also stopped calling `process.exit` for `--help`/`--version` — it reports them and the binary acts — so it can be tested at all.
  
  **Three query backends, three copies of the same two lookup tables.** `IFC_SUBTYPES`, `expandTypes` and the `related()` relationship map were byte-identical in the viewer's `query-adapter`, `@ifc-lite/cli`'s `HeadlessBackend` and `@ifc-lite/mcp`'s `backend-query`, behind one SDK query API. Only the CLI copy had tests, so the other two were free to drift: deleting `IFCSLABELEMENTEDCASE` from the MCP copy left all 272 of its tests green, meaning `byType('IfcSlab')` could answer differently depending on which surface a caller reached. They now come from `@ifc-lite/parser`, the same home PR [#3009](https://github.com/LTplus-AG/ifc-lite/issues/3009)'s `isProductType` move used, and are covered there rather than by one consumer; that mutation now fails. `@ifc-lite/cli` and `@ifc-lite/mcp` keep publishing `expandTypes` under its old name, so no consumer surface changes.
  
  Putting the SDK's five-entry relationship map next to the parser's eighteen-entry `REL_TYPE_MAP` also makes visible, for the first time, that `related()` exposes five of the relationships the parser indexes — previously that narrowing was invisible in all three copies. Behaviour is unchanged; widening it is now a deliberate edit to one table.
  
  Also documented a near-miss: `harvestUpdatePaths` in `@ifc-lite/collab-server` pre-creates four of the five `TOP` shared types, omitting `annotations`, and reads like an enumeration missing an entry — which would make an `annotations/…` path lock unenforceable. It is not: `Y.applyUpdate` registers any top-level type the update names and `topLevelKeyOf` scans `doc.share`, so the path is harvested regardless. Verified by running, and pinned by two tests so a later "tidy-up" into a fixed list cannot quietly create the hole.
  
  **A fifth pair, found reviewing the fourth: the `<Component>` splitter read two components as one.** Fixing the field parsing above made this reachable, so it belongs in the same change rather than after it. The splitter was `<Component[^>]*(?:\/>|>[\s\S]*?<\/Component>)`, and `[^>]*` is greedy: it eats the `/` of a self-closing tag, so the `\/>` branch can never fire. A uniform list still parsed, because the engine backtracks and gives the `/` back when no later `</Component>` exists. A MIXED list did not.
  
  `writeComponent` emits `<Component .../>` for a component with no child elements and the full form for one with them, so an ordinary selection holding one of each produces exactly that mixed list. The pair matched as ONE element spanning both, and the first component silently inherited the second's `AuthoringToolId` and `OriginatingSystem`. Before this change that was data loss; with the field parsing working it is misattribution, which nothing downstream can detect.
  
  Every fixture in the suite held one shape, which is the one shape the defect cannot reach. There is now one splitter instead of two identical copies, in `parseComponentElements`, with fixtures for the mixed selection, the mixed coloring entry, and a uniform control.
  
  **The attribute fallback did not decode entities.** `AuthoringToolId="A &amp; B"` came back as the literal `A &amp; B` while `<AuthoringToolId>A &amp; B</AuthoringToolId>` came back as `A & B`. Which spelling a file happens to use is not supposed to change the value. All three attribute reads now decode the same way `extractElement` does.
  
  **`reader.ts` was split.** The component, visibility and colouring parsers move to `reader-components.ts` and the XML text helpers to `xml-text.ts`. That is what put one splitter where there were two, and it takes `reader.ts` from 1204 lines to 1045. The module-size gate was genuinely RED before it (1204 against a 1190 budget), and the freed budget is banked rather than left as slack: the row drops to 1045 in the same commit that shrank the file. 1045 is still far above the ~400-line house guideline, so this pays a gate, not the rule behind it.
  
  **Two smaller ones in `@ifc-lite/mcp`.** `--help`/`--version` set `process.exitCode` and return instead of calling `process.exit(0)`, which can truncate stdout when it is a pipe. That makes `ifc-lite-mcp` match its sibling binary, `packages/cli/src/index.ts`, which already returns rather than exits. The same write-then-exit shape survives at about ten sites in `@ifc-lite/cli`'s subcommands; widening to those changes control flow (several exit non-zero) in a package this change does not otherwise open, so they are deliberately left. And four user-facing strings advertised the top clashes "by |distance|" while the code sorts by signed distance. The file's own docstring already warned that an absolute-value sort inverts the hard-clash order, so the text contradicted both the implementation and the comment beside it.
  
  **Reviewing the splitter fix turned up four more in the same file, three of them the same shape.** Fixing them here rather than filing them, because they live in the function the split just moved and the remedy is the one already applied.
  
  `<Visibility DefaultVisibility="false"/>` is schema-legal, since `<Exceptions>` and `<ViewSetupHints>` are both optional. Matching only the paired form returned `undefined` for the WHOLE `<Components>` block, dropping the selection and colouring with it. That is the same missing self-closing branch as the component splitter, twenty lines away.
  
  `DefaultVisibility` was matched against the entire `<Components>` string rather than the `<Visibility>` element, so the attribute on any earlier element won. A file whose `<Visibility>` says `true` with a `DefaultVisibility="false"` anywhere ahead of it hid every element: the exact opposite of what it asked for.
  
  Attribute fallbacks were read from the whole element rather than its opening tag, so `<Component IfcGuid="G"><Child OriginatingSystem="x"/></Component>` reported the child's `x` as the component's own. They also lacked the `\b` name anchor that `reader.ts`'s own `extractAttr` has, so `XAuthoringToolId="sneaky"` satisfied a search for `AuthoringToolId`.
  
  And an EMPTY value now reads as absent whichever spelling carries it. `<AuthoringToolId></AuthoringToolId>` returned `''`, which passed the "a component needs some identity" guard with no identity, and `writeComponent` then wrote it back as a bare `<Component/>` that the reader discards. Three spellings of nothing disagreeing is the defect this changeset opens with.
  
  `IfcGuid` is now entity-decoded like every other field, matching `writeComponent`, which already escapes it. A real IFC GUID contains no `&`, which is why nothing reached it.
  
  Each of these is pinned by a fixture that fails without its fix; all six were checked by reverting the fix and watching the fixture go red.
  
  **`unescapeXml` decodes numeric character references**, not only the five named entities `escapeXml` writes. Other authoring tools emit `&[#38](https://github.com/LTplus-AG/ifc-lite/issues/38);` and `&#x26;`, both legal XML, and those stayed encoded in the data.
  
  It is now a single pass rather than a chain of five `replace` calls. The chain had to decode `&amp;` last, or a literal `&lt;` written as `&amp;lt;` was corrupted into `<` by the earlier pass; adding numeric forms to that chain reintroduces the same hazard from a second direction, since `&[#38](https://github.com/LTplus-AG/ifc-lite/issues/38);lt;` decodes to `&lt;` and would be swept again. A single pass never looks at its own output, so the ordering question stops existing. An unrecognised or out-of-range reference is left untouched, because losing a character from someone else's archive is worse than leaving one encoded.
  
  **`clash_review` asked for something the data could not support.** The prompt requested a top-20 list "ordered by severity", but `clash_matrix` selects `sampleClashes` with `sortClashes(clashes, 'distance')` and caps it, so a high-severity clash with a large distance is not in the sample at all. A severity-ranked list built from it would silently omit exactly the items it claims to rank. The prompt now orders by distance and points at `bySeverity` for the severity picture, which is a complete count over every clash. The tool's own description says which half is complete and which is capped, and `clashReview.description` no longer says "prioritize by severity".

- [#3115](https://github.com/LTplus-AG/ifc-lite/pull/3115) [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330) Thanks [@louistrue](https://github.com/louistrue)! - CSV: numeric cells export as numbers. **The formula guard's default changed.**
  Pass `exemptNumbers: false` to `escapeCsvCell` / `guardSpreadsheetFormula` to
  keep the old behaviour.
  
  **Read this first if you consume `@ifc-lite/export`.** The CWE-1236 guard
  prefixes a leading `=`, `+`, `-`, `@`, TAB or CR with `'` so a spreadsheet reads
  the cell as text. It now makes one exception by default: a cell that is *wholly*
  a signed number is left alone. Nothing in your code has to change for the
  behaviour to change, which is why this is called out here rather than in a
  footnote.
  
  The exception cannot weaken the guard. The exempted language contains only
  `+ - . e E` and the digits `0-9`, which cannot spell a function name, a cell
  reference or a `(`. `=`, `@`, TAB and CR are never exempted, `-0.35=cmd` is not
  wholly a number and stays guarded, and a leading invisible character defeats the
  exemption rather than the guard, so `<ZWSP>-1` is still prefixed.
  
  **What it costs.** The default has to guess from the text, because most callers
  hand it a bare string, and guessing gets identifiers wrong: a `+`-prefixed phone
  number is wholly numeric as text, so it is written bare and Excel renders
  `4.1791E+10` with the `+` gone. `-007` becomes `-7`. Both were previously kept
  exactly, as `'`-prefixed text.
  
  The viewer's Lists CSV does not guess, because it has the value itself: it
  exempts a cell when the value really is a number and guards it otherwise, so a
  phone number stays text there and a measure stays summable even in a column that
  also holds text. So this cost applies to the writers that only ever see strings,
  which is the CLI, the SDK, MCP, the compare report, search results, zone tables
  and `@ifc-lite/lists`' own CSV. Pass `exemptNumbers: false` to opt any of them
  out.
  
  **Why the exception exists.** `@ifc-lite/lists` had exempted numbers since [#1772](https://github.com/LTplus-AG/ifc-lite/issues/1772)
  ("`-0.35` exported as `'-0.35` and broke Excel SUM()") while every other writer
  guarded them, so the same list exported two ways did not match. The policy is
  now one default rather than eleven call-site decisions that drift.
  
  **The viewer's Lists CSV stopped formatting numbers before writing them.** It
  ran every value through the display formatter, which calls `toLocaleString()` on
  integers. Under en-US that wrote `"-1,000"`, quoted because of the comma, so the
  column stopped summing. Under a locale that groups with `.` it wrote a bare
  `-3.000`, which a spreadsheet in a `,`-grouping locale reads back as **-3**, a
  silent 1000x error in a quantity column. Exempting numbers fixes neither, since
  neither string is wholly numeric in the locale that produced it. CSV is
  machine-readable output, so it now writes the number, matching what the XLSX
  writer always did. PDF, which a human reads, is unchanged.
  
  Two consequences of that, both deliberate. Unit-converted values now show their
  full double precision (3 ft in metres is `0.9144000000000001`, not `0.9144`),
  which is the same value the XLSX export already carried, so the two agree. And grouping a
  list by a numeric column used to hard-code that column as non-numeric in the
  schedule/pivot export, where the grouping value is the *only* place the value
  appears; it wrote `"'-3,000"` and nothing else for -3000. Schedule grouping
  columns now inherit `numeric` and carry the raw value, falling back to the group
  label where a bucket holds values that merely format alike.
  
  **The numeric test no longer backtracks.** It was
  `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/`, quadratic on a failing match and
  reached only after a trigger matched, so `-` plus 60k digits took ~1.8s. IFC
  property text is attacker-controllable, which made that a denial of service on
  an export. It is a linear scan now, and lives in `@ifc-lite/encoding` (no
  dependencies, already depended on by both callers) as the new `isWhollyNumeric`
  export, so there is one copy per language rather than one per package. The
  accepted language is unchanged, checked by sweeping every string up to four
  characters over the alphabet it is built from against the old regex.

- [#3034](https://github.com/LTplus-AG/ifc-lite/pull/3034) [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b) Thanks [@louistrue](https://github.com/louistrue)! - Stop dropping entities from an unfiltered query, and stop reporting their class as `Unknown`, when the curated `IfcTypeEnum` does not carry it.
  
  **`isProductType` now keys on the inheritance chain.** It gated on `IfcTypeEnumFromString(type) !== Unknown`, and `TYPE_STRING_TO_ENUM` is a curated 138-entry subset — the same table PR [#3009](https://github.com/LTplus-AG/ifc-lite/issues/3009) found rejecting standard buildingSMART classes. An unfiltered `bim.query()` walks `store.entityIndex.byType` and keeps only entries this predicate accepts, so every class outside those 138 was absent from the result with nothing to say so. On a 176k-entity MEP model that was every `IfcAirTerminal` (139), every `IfcDuctFitting` (383) and every `IfcDistributionPort` (2,053): 2,575 real elements, reported as not present rather than as unclassified.
  
  The gate is now `isQueryableObjectType` in `@ifc-lite/parser`: `getInheritanceChain(type).includes('IfcObjectDefinition')`, minus `IfcTypeObject` descendants. It lives in the parser rather than in each backend because `isProductType` was a verbatim copy in `packages/cli` and `packages/mcp` and only the CLI copy had tests — a predicate that had just diverged once should not be left in two places to diverge again. Both backends now alias the single implementation and keep publishing it under the old name. That is the exact line the four prefix tests were approximating: `IfcObjectDefinition` covers products, type objects, groups, systems and `IfcContext`, and excludes the other two `IfcRoot` branches, `IfcPropertyDefinition` and `IfcRelationship`. The chain resolves across the bundled schema union, so it answers for classes the pin omits. `IFC_ENTITY_NAMES` alone would not work here: it carries all ~880 classes, so keying on "is a known IFC name" floods the same query with that model's 42,024 `IfcCartesianPoint`.
  
  The MCP `dataQuality` audit counts the same set, so its score moves for an unchanged file: ports, groups, systems and annotations now enter the naming denominator that the 138-entry table kept out, and most of them are unnamed.
  
  **Behaviour change worth planning for:** on that model an unfiltered `bim.query()` returns 3,090 entities where it returned 515. The growth is real elements that were missing, and it is dominated by ports on MEP models. Callers that want the narrower set should filter with `byType`.
  
  **`EntityNode.type` no longer answers `Unknown` for an entity the product table does not index.** `store.entities` indexes products, so `getTypeName` has no row for `IfcPropertySet`, `IfcElementQuantity`, `IfcRelDefinesByProperties` or `IfcRelAssociatesMaterial` and answered `'Unknown'` for all four, while `entityIndex.byId` carried the class the whole time as the raw uppercase STEP token. `type` is what callers key passes on, so iterating a model's classes by it skipped 8,928 entities on that same model. It now falls back to the index and canonicalises through `normalizeIfcTypeName`, which resolves against the bundled schema union. `IFC_ENTITY_NAMES` would have been the same curated-subset trap one file over: it is ~880 hand-maintained entries whose generator script no longer exists, so an `IfcMove` on an IFC2X3 model came back as the raw `IFCMOVE` token — a second wrong answer.
  
  `QueryResultEntity.type`, which is what `EntityQuery.execute()` returns, carried the identical getter and is fixed with it. Both now call one `resolveEntityTypeName`; fixing only `EntityNode` would have left the two disagreeing on the same entity.
  
  Verified against the real columnar parser, not only against the query package's mock store. With both changes reverted, 3 of the 5 new CLI tests fail and 1 of the 4 new query tests fails; the two CLI tests that still pass are the ones asserting what stays excluded.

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

- [#3102](https://github.com/LTplus-AG/ifc-lite/pull/3102) [`7ff31ba`](https://github.com/LTplus-AG/ifc-lite/commit/7ff31ba854671a9ca3ebbf30b15e928e1b52a8b9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - CSV cell escaping now has one implementation per language
  
  `@ifc-lite/export` gains `escapeCsvCell` and `guardSpreadsheetFormula`. Every
  CSV writer in the SDK, CLI and MCP now calls them instead of carrying its own
  copy of the RFC 4180 quoting and the CWE-1236 spreadsheet formula-injection
  guard.
  
  Two behaviour changes come with that, in the copies that were behind:
  
  - The formula trigger is looked for **past** any leading invisible characters
    (Unicode `Cf` + `Z`: BOM, zero-width space, LTR mark, non-breaking space,
    U+2028/U+2029, ordinary spaces). The copies in the CLI, MCP and the SDK's
    CSV export tested it anchored at offset 0, so a crafted IFC value such as
    `﻿=HYPERLINK(...)` was exported unguarded.
  - Those invisibles are looked past, not deleted. The one hardened copy removed
    them, and its character class included U+0020, so leading spaces were stripped
    from exported cells — RFC 4180 §2.4 says spaces are part of the field.
  
  Cells with no leading invisible and no formula trigger are unchanged.
  
  The Rust exporter (`ifc_lite_export::csv_cell`) carries the matching
  implementation, and both are pinned to one shared table of test vectors so the
  two languages cannot drift apart.

- [#3034](https://github.com/LTplus-AG/ifc-lite/pull/3034) [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b) Thanks [@louistrue](https://github.com/louistrue)! - Make `bim.mutate.*` persist in the headless CLI and MCP backends instead of silently discarding every edit.
  
  `HeadlessBackend.createMutateAdapter` answered `setProperty`, `setAttribute` and `deleteProperty` with no-ops in both `packages/cli` and `packages/mcp`. Nothing threw and nothing returned a failure, so an `ifc-lite run` script could call `bim.mutate.setProperty` six thousand times, report six thousand edits, and get an export back byte-for-byte identical to its input. The write path that does persist was already present — `MutablePropertyView`, which `StepExporter` reads when `applyMutations` is on, and which `bim.store.*` and `bim.spaces.*` already routed into — nothing connected `bim.mutate` to it.
  
  Both backends now share `createHeadlessMutateAdapter` from `@ifc-lite/sdk`, which owns `MutateBackendMethods` and already depends on `@ifc-lite/mutations`. The adapter takes a thunk rather than a view so the overlay is still built on first write and a read-only session pays nothing.
  
  Values are classified before they are stored. `MutablePropertyView.setProperty` defaults to `PropertyValueType.String`, so forwarding a raw JavaScript value wrote `IFCLABEL('true')` where the caller passed `true`; `propertyValueTypeOf` maps boolean to `IFCBOOLEAN`, whole numbers to `IFCINTEGER` and the rest to `IFCREAL`.
  
  `undo` and `redo` still answer `false` and `batchBegin`/`batchEnd` are still accepted and ignored: the mutation history they would walk belongs to the viewer's store, and a headless session has none. That is now documented at the adapter rather than implied by a bare stub.
  
  The browser viewer's adapter had the same defect from the other direction: it forwarded the raw value to `mutationSlice.setProperty`, whose `valueType` also defaults to `String`, so `bim.mutate.setProperty(ref, pset, prop, true)` wrote `IFCLABEL('true')` there too. It now passes `propertyValueTypeOf`, which is also why that helper is exported. The two other character-identical copies of the classifier — `detectValueType` in the MCP mutation tool and `inferValueType` in the CLI gym ops — now alias it, so the paths cannot diverge on a future correction.
  
  Verified on the export, not on the overlay — reading the view back passes against the broken adapter too. With the original no-ops restored, 5 of the 6 new CLI tests fail; the sixth is the control that asserts an unmutated re-export still contains the original name.

- [#2988](https://github.com/LTplus-AG/ifc-lite/pull/2988) [`f135c02`](https://github.com/LTplus-AG/ifc-lite/commit/f135c02624b8a7aa1915068405545d108f55fce4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ids_validate`'s summary reporting a specification as failed when it legitimately passed while matching zero entities.
  
  `summarizeIdsReport` cast the report to a hand-written minimal shape,
  ignored `spec.status` entirely, and used `entityResults.length > 0` as the
  pass condition for a specification. A specification with an explicit
  `minOccurs="0"` (or a prohibited spec that correctly matches nothing) is a
  legitimate pass with zero matched entities -- the validator's own
  `report.summary` already gets this right, but the tool never read it.
  
  `summarizeIdsReport` now projects `report.summary` directly instead of
  re-deriving the counts, and the report parameter is typed as the real
  `IDSValidationReport` rather than `unknown`, so there is no longer a
  hand-written shape for the two to drift apart on.
- Updated dependencies [[`93b450c`](https://github.com/LTplus-AG/ifc-lite/commit/93b450c1cc0c3cee811625989edb82cf522c70c4), [`ddf9f1d`](https://github.com/LTplus-AG/ifc-lite/commit/ddf9f1da830cef5f941ea09e8aee19624e9def3a), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`e19aa0e`](https://github.com/LTplus-AG/ifc-lite/commit/e19aa0ef271eccc7f2f6862b8580e9f98dbd1a66), [`66697fc`](https://github.com/LTplus-AG/ifc-lite/commit/66697fc57de1de4475a2c5eed4361e0e378e0f7a), [`447f02e`](https://github.com/LTplus-AG/ifc-lite/commit/447f02eefc2933c63c03aea6c7793343df20fcd7), [`228bbe7`](https://github.com/LTplus-AG/ifc-lite/commit/228bbe730522148ea797780c5acd08502b18a3a3), [`e6caf11`](https://github.com/LTplus-AG/ifc-lite/commit/e6caf11a8f8d9d8634a6811b6705ab3367cd02e0), [`2580830`](https://github.com/LTplus-AG/ifc-lite/commit/25808308bbbc63eb0fd8b25e6dd0c08864adb6a8), [`b25b2e7`](https://github.com/LTplus-AG/ifc-lite/commit/b25b2e7387bd365fda02d48095266f16b4f05cd7), [`7ff31ba`](https://github.com/LTplus-AG/ifc-lite/commit/7ff31ba854671a9ca3ebbf30b15e928e1b52a8b9), [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330), [`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`8571d70`](https://github.com/LTplus-AG/ifc-lite/commit/8571d70270d072170fc4e204e8b0d11a424d2330), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`bc2e5e5`](https://github.com/LTplus-AG/ifc-lite/commit/bc2e5e56d7324f605b15b6e6f939849859a5d0ad), [`1118399`](https://github.com/LTplus-AG/ifc-lite/commit/11183991d9fb042221d20f1ca432dc0b2293c928), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`063a140`](https://github.com/LTplus-AG/ifc-lite/commit/063a1408e4c54ebc874618f8d68fe298ed3f3a6f), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`f76c805`](https://github.com/LTplus-AG/ifc-lite/commit/f76c80511dce5ffc1756365b786042c4bc64808d), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`4a8fe77`](https://github.com/LTplus-AG/ifc-lite/commit/4a8fe77707127d251702610490f53430610e4ef7), [`ffcc9e6`](https://github.com/LTplus-AG/ifc-lite/commit/ffcc9e6f048cd263a5b70946417c9b6aceec1bec), [`4a8fe77`](https://github.com/LTplus-AG/ifc-lite/commit/4a8fe77707127d251702610490f53430610e4ef7), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`0146f0a`](https://github.com/LTplus-AG/ifc-lite/commit/0146f0a3b2ed36313f7f91236bcc95587cdcc8d3), [`f449776`](https://github.com/LTplus-AG/ifc-lite/commit/f4497765cb4e17828ff6ca6b52fb8a96caa2f81f), [`5ea5f99`](https://github.com/LTplus-AG/ifc-lite/commit/5ea5f9969f3a4a3f8b21eb2a90a1df2be48eb7b0), [`412f78c`](https://github.com/LTplus-AG/ifc-lite/commit/412f78c1bf4907f8c230fc149bbb00e0711b6689), [`487866d`](https://github.com/LTplus-AG/ifc-lite/commit/487866dac131bf50a0b3008ddce5db933768dca2), [`932f043`](https://github.com/LTplus-AG/ifc-lite/commit/932f0439fc1625419aae3cf2d9f81a614fb2273c), [`f1ee3e8`](https://github.com/LTplus-AG/ifc-lite/commit/f1ee3e88889281af34f0e382cef7ea57ee9d47c1), [`24c0d75`](https://github.com/LTplus-AG/ifc-lite/commit/24c0d75c5e5f1f162737e82e1ff24f7958b9f9b6), [`754837b`](https://github.com/LTplus-AG/ifc-lite/commit/754837b066172dad8afcdf1a0104f1a021b5f6e5), [`2273a73`](https://github.com/LTplus-AG/ifc-lite/commit/2273a73127d03ec36d667544da6237479737881a), [`131e3dc`](https://github.com/LTplus-AG/ifc-lite/commit/131e3dc84244d9dd24859a5923ef0aef4d6119c4), [`a8587cc`](https://github.com/LTplus-AG/ifc-lite/commit/a8587cc21c309ebd6c87119cb0d1cd6d1005c281), [`945c4d7`](https://github.com/LTplus-AG/ifc-lite/commit/945c4d7a773614dd664feb9490e13372782a543b), [`fdd6121`](https://github.com/LTplus-AG/ifc-lite/commit/fdd61211e41d3e563a7604ac5e0630a9daae2de1), [`b59c520`](https://github.com/LTplus-AG/ifc-lite/commit/b59c5206a154728139d1307bf823e5c5d7c4786a), [`870ec9e`](https://github.com/LTplus-AG/ifc-lite/commit/870ec9ee9a35f798196c59ce82e65e210eddd429), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327), [`af48854`](https://github.com/LTplus-AG/ifc-lite/commit/af488542a19a8559065cfd450d0eaad5ba2f7489), [`3969c52`](https://github.com/LTplus-AG/ifc-lite/commit/3969c523063d02e501f421e6b42d1a9a516dc2e4), [`bb734da`](https://github.com/LTplus-AG/ifc-lite/commit/bb734da27afbea4b6e595714950cdb195cddeb1f), [`043e06a`](https://github.com/LTplus-AG/ifc-lite/commit/043e06a05c6625fef91bb17d84e3a3447f1379e3)]:
  - @ifc-lite/bcf@2.0.0
  - @ifc-lite/parser@4.3.0
  - @ifc-lite/collab@0.6.0
  - @ifc-lite/extensions@0.5.0
  - @ifc-lite/ifcx@3.0.0
  - @ifc-lite/merge@0.4.4
  - @ifc-lite/export@3.0.0
  - @ifc-lite/sdk@3.0.0
  - @ifc-lite/data@3.4.1
  - @ifc-lite/geometry@4.0.0
  - @ifc-lite/query@2.0.0
  - @ifc-lite/ids@1.15.49
  - @ifc-lite/clash@1.9.1
  - @ifc-lite/mutations@1.27.0
  - @ifc-lite/viewer-core@0.2.14
  - @ifc-lite/create@2.2.0

## 0.11.3

### Patch Changes

- [#2845](https://github.com/LTplus-AG/ifc-lite/pull/2845) [`8226c0a`](https://github.com/LTplus-AG/ifc-lite/commit/8226c0aae9c4ca641b970873c0a0adf648429205) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two declared-but-ignored MCP tool inputs.
  
  `ids_validate`'s `locale` field (`en`/`de`/`fr`) was read into a variable and immediately discarded (`void input.locale`); no translator was ever built, so every call produced English `failureReason` / requirement-description text regardless of the requested locale. It now builds a `@ifc-lite/ids` translation service from `locale` and passes it into `validateIDS`, so `de`/`fr` actually translate the report.
  
  `geometry_bbox` / `geometry_volume` / `geometry_area`'s `global_id` / `global_ids` selectors resolved by scanning the parsed store directly, never consulting the session's pending-mutation overlay. That put them out of step with every other GlobalId-keyed tool (`get_entity`, `query_entities`, `bsdd_match`, `entity_delete`, ...), which all fold the overlay per the [#2014](https://github.com/LTplus-AG/ifc-lite/issues/2014)/[#2015](https://github.com/LTplus-AG/ifc-lite/issues/2015) one-resolution-rule: an entity created this session (`entity_create`) was invisible to the geometry tools by GlobalId even though `get_entity` found it immediately, and an entity queued for deletion (`entity_delete`) stayed resolvable there after `get_entity` already reported it gone. `resolveExpressIds` now resolves `global_id`/`global_ids` through the same overlay-aware `resolveGlobalIds` helper `get_entity` and `entity_delete` use.

- [#2734](https://github.com/LTplus-AG/ifc-lite/pull/2734) [`2edf1c6`](https://github.com/LTplus-AG/ifc-lite/commit/2edf1c60023832a7a9a3629e9d5aaa40e4be1e35) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ServerConfig.autoOpenViewer` / `.viewerPort` being declared on the public
  `MCPServer` config type but never read by the server (issue [#2731](https://github.com/LTplus-AG/ifc-lite/issues/2731), finding 4).
  
  `MCPServer` takes `config: Partial<ServerConfig>` in its constructor, and the
  sibling fields `readOnly`, `bsddEndpoint`, `samplingEnabled` and
  `allowedPaths` are honoured via `ctx.config.*` — but `autoOpenViewer` and
  `viewerPort` were not. The CLI's own `--viewer` / `--viewer-port` auto-open
  behaviour came entirely from separate local variables (`opts.autoViewer`,
  `opts.viewerPort`) that happened to be written into `config` but never read
  back out of it. An embedder constructing `MCPServer` directly with
  `config: { autoOpenViewer: true }` got nothing, silently.
  
  Adds `MCPServer.maybeAutoOpenViewer(overrides?)`, which opens the in-process
  viewer for the first loaded model when configured to do so and no-ops
  otherwise. Precedence: an explicit `overrides` argument (what a CLI flag
  represents) beats `this.config` (set at construction, e.g. by an embedder)
  beats the built-in default (no auto-open, port 0). The CLI now calls this
  method with `{ autoOpen: opts.autoViewer, port: opts.viewerPort }` instead of
  calling `server.viewer.open()` directly, so its `--viewer` / `--viewer-port`
  behaviour is unchanged but now goes through the same config-aware path any
  other caller gets.

- [#2850](https://github.com/LTplus-AG/ifc-lite/pull/2850) [`5660d53`](https://github.com/LTplus-AG/ifc-lite/commit/5660d53f5326188c474bb0c31d3e1ff6b104426c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `mutation_batch` dispatching each sub-op with its raw, pre-validation `args` instead of `validateInput`'s validated result.
  
  Same shape as the collab-server bug in [#2846](https://github.com/LTplus-AG/ifc-lite/issues/2846): `mutation_batch`'s per-op loop already calls `validateInput(tool.inputSchema, subArgs)` and checks `validation.valid`, but then handed `subArgs` — the original, unvalidated object — to `tool.handler`, discarding `validation.value`. A single, non-batched call to the same tool goes through `MCPServer.handleToolCall`, which correctly dispatches with `validation.value` (the schema-default-filled result).
  
  No sub-tool on the batch whitelist (`entity_set_property`, `entity_delete_property`, `entity_set_attribute`, `entity_create`, `entity_delete`) currently declares a schema `default`, so this had no observable effect today — but the moment one does, a batched call and a single call would silently disagree about what an omitted field means, exactly like the `handleMessage`/`verifyWithReplayProtector` divergence, and the mismatch would be invisible to any test that only exercises `validateInput` in isolation or only exercises the reject path through `mutation_batch`.
  
  `mutation_batch` now dispatches with `validation.value`, matching the single-call path.
- Updated dependencies [[`b9faf82`](https://github.com/LTplus-AG/ifc-lite/commit/b9faf8296f86943914c30550af8131fee250d4c8), [`8f89331`](https://github.com/LTplus-AG/ifc-lite/commit/8f893311b170a983e160737bd9479c3caf961911), [`bc179f6`](https://github.com/LTplus-AG/ifc-lite/commit/bc179f6a1091c8c307a07b31d8c30fbba140e4a9), [`b9faf82`](https://github.com/LTplus-AG/ifc-lite/commit/b9faf8296f86943914c30550af8131fee250d4c8), [`48b204b`](https://github.com/LTplus-AG/ifc-lite/commit/48b204b868016aad29b694b53ac8ace5e76a0542), [`b14e710`](https://github.com/LTplus-AG/ifc-lite/commit/b14e710ae8d56f518f84abb4d4ec8d1f98aacad8), [`05592f8`](https://github.com/LTplus-AG/ifc-lite/commit/05592f8c1ef5b34a00c2ea077542dc68107a7ae5), [`432fdb8`](https://github.com/LTplus-AG/ifc-lite/commit/432fdb8dd12dd90af17d1ca3ce24a2fd5b7168b0), [`6a43522`](https://github.com/LTplus-AG/ifc-lite/commit/6a43522cdf3b0a9b0f7ce303b59f479dca2a2aca), [`b699875`](https://github.com/LTplus-AG/ifc-lite/commit/b6998754039676def950735335147556afcb2977), [`b3a4d30`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4d307c50c9b0a8b8bb0e29952c4a98e417c16), [`0a10389`](https://github.com/LTplus-AG/ifc-lite/commit/0a1038972a72b27bda99c8793055efe39d623f10), [`5334bd1`](https://github.com/LTplus-AG/ifc-lite/commit/5334bd1589acb1c4b81a1f255d1a9171530b1467), [`b1ac6be`](https://github.com/LTplus-AG/ifc-lite/commit/b1ac6be425cd89ff90eaab02636211f0d928b3e6), [`c688a12`](https://github.com/LTplus-AG/ifc-lite/commit/c688a1272ec72d575e8ecf78072e0a0084b517ca), [`4ce3879`](https://github.com/LTplus-AG/ifc-lite/commit/4ce38798211b6b5f84e5b21ed335aa80fe1514c4), [`79322b6`](https://github.com/LTplus-AG/ifc-lite/commit/79322b6e76049be0df3b07149c711414bd80863e), [`2156528`](https://github.com/LTplus-AG/ifc-lite/commit/2156528c926114233c79ba74925c0c8656f1ea65), [`7869a90`](https://github.com/LTplus-AG/ifc-lite/commit/7869a90f35384ceba40b7ce4f3e9fadbe6990fa8), [`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`989ee2c`](https://github.com/LTplus-AG/ifc-lite/commit/989ee2c4e396575529488c17b73e1a884e4e8b9d), [`1cda2d0`](https://github.com/LTplus-AG/ifc-lite/commit/1cda2d04dc66542892dd0181768c027b3d1b4e6f), [`b4740a1`](https://github.com/LTplus-AG/ifc-lite/commit/b4740a1fb18050c065e8fbd58714626bdf852f00), [`5a9ecfb`](https://github.com/LTplus-AG/ifc-lite/commit/5a9ecfb6bcd3190eae4463bd8926cf38a2143496), [`9fb50eb`](https://github.com/LTplus-AG/ifc-lite/commit/9fb50ebcfaaf2926b2badd4d4d8dfc6ca55b762f), [`969cff9`](https://github.com/LTplus-AG/ifc-lite/commit/969cff95a77ce4c17a949a93632c8a0378fd3ede), [`a29b040`](https://github.com/LTplus-AG/ifc-lite/commit/a29b04069fec3c6b726f49fc58054e535c255034), [`cc19a8d`](https://github.com/LTplus-AG/ifc-lite/commit/cc19a8d4a79a5e8563a90ab663b28e1b93ef9c18), [`36e4eca`](https://github.com/LTplus-AG/ifc-lite/commit/36e4eca3b19a2fe02f1679acc9a2a43cd90aa163), [`a7b8a20`](https://github.com/LTplus-AG/ifc-lite/commit/a7b8a201eaecd411a4246421893e887bf55aafd3), [`ad50aa9`](https://github.com/LTplus-AG/ifc-lite/commit/ad50aa9751c31f6895944e26ce19fe8cbbf3018e), [`ccc38b0`](https://github.com/LTplus-AG/ifc-lite/commit/ccc38b0de9925a3de1106893a5785117e0e7551d), [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa), [`679c7cb`](https://github.com/LTplus-AG/ifc-lite/commit/679c7cb680ab0d8f17e8f5c267fdb424049ec0d0), [`ae14cd3`](https://github.com/LTplus-AG/ifc-lite/commit/ae14cd3036f11c039d9b7cd786acf51a68b884dc), [`f31822b`](https://github.com/LTplus-AG/ifc-lite/commit/f31822b0833e1bcd76c43736daf1d76cb3e59914), [`4d1c611`](https://github.com/LTplus-AG/ifc-lite/commit/4d1c611b822e80a6123b040887a31cdb43c460da), [`5254699`](https://github.com/LTplus-AG/ifc-lite/commit/52546994268440a468de81ce6ac0b385e6ef73d7), [`c233d48`](https://github.com/LTplus-AG/ifc-lite/commit/c233d48a935a70851271b61a305f43dd9261dcca), [`b28a629`](https://github.com/LTplus-AG/ifc-lite/commit/b28a629d49f279ce01537cb06ae4c28f32beb2bb), [`1900a1a`](https://github.com/LTplus-AG/ifc-lite/commit/1900a1a9f8174ef874dddbd1541ccadd9a89415e), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2), [`b7d2a11`](https://github.com/LTplus-AG/ifc-lite/commit/b7d2a11345add8acdf0926ade5d4c1ca19ccecf7), [`c849b13`](https://github.com/LTplus-AG/ifc-lite/commit/c849b1395511e48ed6c8b6bd01bc0b1a66d60bfa), [`adc37ca`](https://github.com/LTplus-AG/ifc-lite/commit/adc37cac288e53be88796fddf06b0a7ae179f451), [`2affb53`](https://github.com/LTplus-AG/ifc-lite/commit/2affb534e8ed7b339dc52984789638d4ea4774bc), [`adc37ca`](https://github.com/LTplus-AG/ifc-lite/commit/adc37cac288e53be88796fddf06b0a7ae179f451), [`f19206b`](https://github.com/LTplus-AG/ifc-lite/commit/f19206b8912ba418627373e147c1699019450ebf), [`c49c7f6`](https://github.com/LTplus-AG/ifc-lite/commit/c49c7f644cd7930bd3937ed850f3864aa516934b)]:
  - @ifc-lite/bcf@1.18.2
  - @ifc-lite/collab@0.5.0
  - @ifc-lite/mutations@1.26.1
  - @ifc-lite/clash@1.9.0
  - @ifc-lite/geometry@3.8.4
  - @ifc-lite/parser@4.2.0
  - @ifc-lite/query@1.14.17
  - @ifc-lite/data@3.4.0
  - @ifc-lite/ids@1.15.48
  - @ifc-lite/create@2.1.2
  - @ifc-lite/ifcx@2.3.7
  - @ifc-lite/sdk@2.1.3
  - @ifc-lite/export@2.9.4
  - @ifc-lite/merge@0.4.3
  - @ifc-lite/viewer-core@0.2.13

## 0.11.2

### Patch Changes

- Updated dependencies [[`7f2d9cf`](https://github.com/LTplus-AG/ifc-lite/commit/7f2d9cf1fdcf8facd9bf3f1445ddf3c665206b76), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`8324512`](https://github.com/LTplus-AG/ifc-lite/commit/8324512daee39a018056aa88a148f72791db89c4), [`5cf117d`](https://github.com/LTplus-AG/ifc-lite/commit/5cf117d1eb16dba7f3e7be67114e26ce3ec44a8f), [`5086c57`](https://github.com/LTplus-AG/ifc-lite/commit/5086c5729b6ae8ad967aafa91d96dfdb37327599), [`307693c`](https://github.com/LTplus-AG/ifc-lite/commit/307693c678d525ab007773f74e13a308bfe63b34), [`649aa0c`](https://github.com/LTplus-AG/ifc-lite/commit/649aa0ccbc4e67c233b9175a6a2f9c8e1ff310ec), [`2d87b39`](https://github.com/LTplus-AG/ifc-lite/commit/2d87b3919c0ca5afff03e205c5f598142bbc980d), [`5086c57`](https://github.com/LTplus-AG/ifc-lite/commit/5086c5729b6ae8ad967aafa91d96dfdb37327599), [`7cd8193`](https://github.com/LTplus-AG/ifc-lite/commit/7cd81939ed4acf9e93686d1d96dddcf7606fb59a)]:
  - @ifc-lite/clash@1.7.0
  - @ifc-lite/parser@4.1.0
  - @ifc-lite/geometry@3.8.3
  - @ifc-lite/diff@0.7.0
  - @ifc-lite/export@2.9.2
  - @ifc-lite/ids@1.15.47
  - @ifc-lite/sdk@2.1.2
  - @ifc-lite/ifcx@2.3.6
  - @ifc-lite/merge@0.4.2

## 0.11.1

### Patch Changes

- [#2389](https://github.com/LTplus-AG/ifc-lite/pull/2389) [`e20c520`](https://github.com/LTplus-AG/ifc-lite/commit/e20c520b0c898ecd3c418e338e3684d6f9f39fed) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Move `await gp.init()` inside the `try` in `export_glb`, `export_obj`, `export_ifcx`, and `export_usd`, so an `init()` rejection reaches `dispose()` instead of skipping it.

  All four handlers in `packages/mcp/src/tools/export.ts` called `await gp.init()` before the `try { ... } finally { gp.dispose(); }` block, so an `init()` rejection bypassed `dispose()` entirely. `packages/mcp/src/tools/clash.ts` already used the correct shape; all four export tools now match it.

  Scope, stated precisely: this makes the cleanup path _reachable_, which is the shape the codebase already standardises on, but on today's code the recovered `dispose()` is a no-op. `IfcLiteBridge.init()` catches its own failures and calls `reset()`, which nulls `ifcApi` without calling `free()` (`packages/geometry/src/ifc-lite-bridge.ts:229`), and `dispose()` is optional-chained on that now-null handle. So a WASM handle allocated before a late `init()` throw is still not freed after this change — the leak lives one layer down, in the bridge's own error path, and is tracked separately. This change is correct and defensive, but it should not be read as closing that leak.

- [#2328](https://github.com/LTplus-AG/ifc-lite/pull/2328) [`d27d043`](https://github.com/LTplus-AG/ifc-lite/commit/d27d043c62a0243ac95c4b25d7262e96622f3e3e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `descriptor.limit` / `descriptor.offset` in the read backend (`backend-query.ts`) silently ignoring a non-numeric, negative, or `Infinity` value instead of rejecting it. `descriptor.offset && descriptor.offset > 0` (and the equivalent for `limit`) is falsy for `NaN` — every comparison with `NaN` is false — so a caller that computed a bad value from e.g. `Number(userInput)` got back every matching row instead of an error, silently returning more than it asked for. The same falsy-zero shape made `limit: 0` ("no rows") a no-op instead, silently returning every row.

  No built-in MCP tool reaches this today: `query_entities` validates `limit`/`offset` as JSON-Schema integers before its handler runs and paginates separately via its own `paginate()` helper rather than the query builder's `.limit()/.offset()`. The live path is the public SDK surface — `HeadlessLikeBackend` is exported from both `./index.js` and `./browser.js` for embedders, and driving it through `@ifc-lite/sdk`'s fluent `QueryBuilder` (`bim.query().limit(n).offset(m).toArray()`) reaches `descriptor.limit`/`descriptor.offset` directly, unguarded by any tool schema.

  `entities()` now throws on a non-finite or negative `limit`/`offset` instead of quietly serving the wrong slice. `limit: 0` is now a deliberate empty result rather than being silently ignored — a behaviour change, not just a bugfix, and nothing in this package uses `0` as an "unlimited" sentinel.

  Same defect shape as the CLI's `headless-backend.ts` fix ([#2298](https://github.com/LTplus-AG/ifc-lite/issues/2298)); `packages/mcp` has its own parallel implementation of this adapter (not a shared import), with its own tests and release cadence, so it needed its own fix.

- [#2297](https://github.com/LTplus-AG/ifc-lite/pull/2297) [`4565cf3`](https://github.com/LTplus-AG/ifc-lite/commit/4565cf3bf8e04a289cf066a8858ded7c972c1c21) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `mutation_undo` reporting mutations as reverted while leaving the overlay untouched. It only trimmed `MutablePropertyView`'s append-only mutation-history array (documented in `@ifc-lite/mutations` as _not_ poppable for undo) and never reverted the actual property/attribute/entity overlay state, so a caller that undid an edit and then read the entity back still saw the edited value — the tool claimed success on an operation that did nothing. `mutation_undo` now applies the inverse of each reverted mutation (property set/create/delete, attribute set, entity create/delete) to the live overlay, mirroring the viewer's undo-stack dispatch.

  Also fixes `entity_set_attribute` never recording the attribute's prior value in its mutation record, so any consumer of `Mutation.oldValue` (including the undo above) restored to an empty value instead of the true original.

- [#2158](https://github.com/LTplus-AG/ifc-lite/pull/2158) [`15f3c23`](https://github.com/LTplus-AG/ifc-lite/commit/15f3c23a417d3af29a0a8302ce68173b016c6369) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `fullScope()` and `readOnlyScope()` now copy the `scopes` array as well as the
  wrapper object. The shallow spread handed every caller the same array instance
  as the exported `FULL_ACCESS` / `READ_ONLY` constants, so an in-place mutation
  (`readOnlyScope().scopes.push('mutate')`) widened the constant itself and every
  token minted afterwards in the same process carried the extra scope.

- [#2339](https://github.com/LTplus-AG/ifc-lite/pull/2339) [`de7bd04`](https://github.com/LTplus-AG/ifc-lite/commit/de7bd04619a43a32900b188e0507b95e7542d8c8) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking:** `IfcDataStore.source` is now an `IfcSourceBytes` accessor instead of a `Uint8Array` ([#2183](https://github.com/LTplus-AG/ifc-lite/issues/2183)).

  On a 342 MB model the source is 327 MB of the ~671 MB the viewer's main thread holds, and it is resident for the model's whole lifetime because property and attribute reads slice it synchronously during render. The contract "here are all the bytes, contiguous, forever" is what blocks any cheaper representation; the accessor replaces it with "ask for the range you need", which makes every whole-file consumer an explicit `materialize()` call you can see and count.

  This release is behaviour-neutral: the only implementation shipped is the contiguous one, whose `slice` is a `subarray`. STEP export is byte-identical across the default, header-fallback, `visibleOnly`, merged and merged-`visibleOnly` paths (verified against a 44,249-entity model, both new reads mutation-checked). The compressed block-backed implementation lands behind the same interface.

  **Migrating.** Most guards need no change: `byteLength`, `length` and truthiness behave exactly as they did, so the existing `!store.source?.length` shape still compiles and still means the same thing.

  - Reading a range — `store.source.slice(a, b)` and `new TextDecoder().decode(...)` become `store.source.decodeUtf8(a, b)`. `slice` still returns a view.
  - Needing the whole file — `store.source.withMaterialized(bytes => ...)` (or `withMaterializedAsync`), which scopes the buffer so it cannot outlive the call. `materialize()` exists for the cases where scoping is impractical.
  - Constructing a store — wrap with `contiguousSourceBytes(bytes)`, or `EMPTY_SOURCE_BYTES` for stores with no source (server-parsed, synthetic, GLB, point cloud). Helpers that must accept both shapes can normalise with `asSourceBytes`.
  - `parseSourceHeader` now accepts either shape and reads only the first 64 KiB, so exporters no longer materialise a whole file to read its header.
  - `fromTransport` passes an `IfcSourceBytes` argument straight through rather than re-wrapping it. Hydrating several stores from one source (the streaming parser's partial + final pair) should share one accessor, so the memoised `contentKey` is computed once.
  - `toTransferable()` no longer forces the `contentKey` hash. Describing a source for a worker is meant to be cheap; computing the key there would walk the whole file on the sending thread. It now carries the key only when something has already computed it, and `sourceBytesFromTransferable` reads a `null` key as "not computed yet" so the receiver hashes lazily to the same value.

  New exports from `@ifc-lite/parser`: `contiguousSourceBytes`, `EMPTY_SOURCE_BYTES`, `isSourceBytes`, `sourceBytesFromTransferable`, and the `IfcSourceTransfer` type. (`toTransferable` is on the public interface, so its inverse belongs in the same surface -- otherwise a consumer can produce a transfer envelope with no supported way to rehydrate one.) (`asSourceBytes` and the `IfcSourceBytes` type were already exported by the widening step above.)

  `isSourceBytes` is exported because a store built behind an `as unknown as` cast cannot be type-checked on this field, so the contract has to be assertable at runtime -- which is how a producer that kept handing over a raw `Uint8Array` was found.

- Updated dependencies [[`1843d9f`](https://github.com/LTplus-AG/ifc-lite/commit/1843d9f13a7a10183f780ae0a1df9dd225938e73), [`8b09cfd`](https://github.com/LTplus-AG/ifc-lite/commit/8b09cfdadafaea9806e79b73deb9119ea66b5aa4), [`160bf1f`](https://github.com/LTplus-AG/ifc-lite/commit/160bf1fda7ad5f2c7921b833982a53acd1ee79ad), [`a220406`](https://github.com/LTplus-AG/ifc-lite/commit/a2204062ba1fc555e4529896cbc82efccc7a5146), [`29409e5`](https://github.com/LTplus-AG/ifc-lite/commit/29409e57227d3c458707dbc2cf0cb2e8ae8fcf7b), [`5dd1d18`](https://github.com/LTplus-AG/ifc-lite/commit/5dd1d181437bf0d1d357f3c5505049f802beb2cf), [`6635ddf`](https://github.com/LTplus-AG/ifc-lite/commit/6635ddfa91911b0fbc489452c02cf19e232201c3), [`6f5566f`](https://github.com/LTplus-AG/ifc-lite/commit/6f5566fa761f25a02818a750351b0b0db785ef9b), [`55f7591`](https://github.com/LTplus-AG/ifc-lite/commit/55f759154421bd002d0bdc171e82aa93b574470d), [`d260a35`](https://github.com/LTplus-AG/ifc-lite/commit/d260a35669e379e5f465861294391c95ee48cb3d), [`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`51cd3ab`](https://github.com/LTplus-AG/ifc-lite/commit/51cd3ab46c7f9d40588e319e7b2c24ce66e99c29), [`79781f5`](https://github.com/LTplus-AG/ifc-lite/commit/79781f57c50bbc9641516a42d0de53e5b9d89932), [`403f448`](https://github.com/LTplus-AG/ifc-lite/commit/403f4485c21b9928f16566fa482c170f230852b0), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`a220406`](https://github.com/LTplus-AG/ifc-lite/commit/a2204062ba1fc555e4529896cbc82efccc7a5146), [`c866bee`](https://github.com/LTplus-AG/ifc-lite/commit/c866bee62a7d6e40b15a7de63948354cbbe049a7), [`262b9df`](https://github.com/LTplus-AG/ifc-lite/commit/262b9df485e4bfd3760f73c30d93bb518e599b72), [`2e16736`](https://github.com/LTplus-AG/ifc-lite/commit/2e167367037fa3b5d1d2d5d26dd4fb7ac169e2f5), [`710fd83`](https://github.com/LTplus-AG/ifc-lite/commit/710fd83638b51b2e4744a1ac364827a27dc0fc73), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`55f7591`](https://github.com/LTplus-AG/ifc-lite/commit/55f759154421bd002d0bdc171e82aa93b574470d), [`d89960a`](https://github.com/LTplus-AG/ifc-lite/commit/d89960aaab08387fbd2307c0f238bd112c684933), [`f67c622`](https://github.com/LTplus-AG/ifc-lite/commit/f67c622147ea51f2b04b93a7b7a9b485160b3e9c), [`33f11a8`](https://github.com/LTplus-AG/ifc-lite/commit/33f11a82d34b622c9d6d2c417e9fb38a7ace816e), [`8751ba4`](https://github.com/LTplus-AG/ifc-lite/commit/8751ba41dc4d1893530b0f1db6ad0f8fa0d5d3fd), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6), [`51ec81b`](https://github.com/LTplus-AG/ifc-lite/commit/51ec81b125532cd0efe4f004c7ab01f4efe55cb8), [`35e37ac`](https://github.com/LTplus-AG/ifc-lite/commit/35e37ac99ab444773bfec669cfc5cf3937443942), [`dae94e2`](https://github.com/LTplus-AG/ifc-lite/commit/dae94e23f7514945ca60f7074f50f196a90dfc5d), [`8d1972d`](https://github.com/LTplus-AG/ifc-lite/commit/8d1972d059fe5e8725fffbf661cc56bb6a23767b), [`6d52ca3`](https://github.com/LTplus-AG/ifc-lite/commit/6d52ca369fa7cece428a15bedd69ae1d933b888f), [`958aef1`](https://github.com/LTplus-AG/ifc-lite/commit/958aef125743682da75c3da7b41991abd9d36d32), [`de7bd04`](https://github.com/LTplus-AG/ifc-lite/commit/de7bd04619a43a32900b188e0507b95e7542d8c8), [`09d67c7`](https://github.com/LTplus-AG/ifc-lite/commit/09d67c780bf68f58dec3f77920927857c752f8da), [`72bf949`](https://github.com/LTplus-AG/ifc-lite/commit/72bf949bd3a58dfb460c2c445e546d930a248e02), [`512406f`](https://github.com/LTplus-AG/ifc-lite/commit/512406f0d21c7e33b8c84a83865ffaff299e7cc1), [`5d763d6`](https://github.com/LTplus-AG/ifc-lite/commit/5d763d6bde10c0232cbf28e7d8e4e956ebaf4ff1)]:
  - @ifc-lite/bcf@1.17.0
  - @ifc-lite/viewer-core@0.2.12
  - @ifc-lite/collab@0.4.2
  - @ifc-lite/create@2.0.2
  - @ifc-lite/merge@0.4.1
  - @ifc-lite/export@2.8.3
  - @ifc-lite/query@1.14.16
  - @ifc-lite/data@3.2.2
  - @ifc-lite/ids@1.15.42
  - @ifc-lite/ifcx@2.3.4
  - @ifc-lite/parser@4.0.0
  - @ifc-lite/mutations@1.24.2
  - @ifc-lite/geometry@3.7.1
  - @ifc-lite/clash@1.6.5
  - @ifc-lite/sdk@2.0.3

## 0.11.0

### Minor Changes

- [#2052](https://github.com/LTplus-AG/ifc-lite/pull/2052) [`d44b6c1`](https://github.com/LTplus-AG/ifc-lite/commit/d44b6c1710ee86596e96e0204785d2bf7c0940a9) Thanks [@louistrue](https://github.com/louistrue)! - Add OpenUSD ASCII (`.usda`) export — a real Z-up USD stage, distinct from the existing IFCX (USD-flavored JSON) export.

  The stage mirrors the IFC spatial hierarchy as `Xform` prims with `UsdGeomMesh` geometry, `UsdPreviewSurface` materials, and IFC metadata (`ifc:class`, `ifc:GlobalId`, property/quantity sets) as custom attributes; it opens in usdview / Blender / Omniverse. Geometry outside the spatial tree (opening elements, type-product meshes) is placed under a synthetic `Unassigned` prim rather than dropped, and each mesh carries its placement as a `double3 xformOp:translate` so georeferenced models keep full precision.

  - `@ifc-lite/geometry`: `GeometryProcessor.exportUsd(bytes)` (and `IfcLiteBridge.exportUsd`) returning the `.usda` bytes.
  - `@ifc-lite/cli`: `ifc-lite export --format usd` (whole-model; entity filters do not apply).
  - `@ifc-lite/mcp`: the `export_usd` tool.

### Patch Changes

- [#2125](https://github.com/LTplus-AG/ifc-lite/pull/2125) [`07c0b4c`](https://github.com/LTplus-AG/ifc-lite/commit/07c0b4cc5a0b5617ed6ad300639e5c52ce225d44) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `ViewerManager` now warns once per session when an SSE frame from the viewer fails to parse as JSON, or when GlobalId enrichment fails for a picked selection ([#2100](https://github.com/LTplus-AG/ifc-lite/issues/2100) follow-up). Both paths still degrade the same way as before — a bad frame is dropped, a selection without a GlobalId is still reported — but they no longer swallow the failure with no diagnostic at all. Both triggers are viewer-client controlled and can repeat at high frequency (once per frame, once per pick), so the warning is a once-per-session latch rather than a per-occurrence log, reset the next time `open()` starts a session.

- Updated dependencies [[`2c47277`](https://github.com/LTplus-AG/ifc-lite/commit/2c47277ee6dfbd9779eb4948d1f2e7b0ea61d00e), [`5371d7d`](https://github.com/LTplus-AG/ifc-lite/commit/5371d7def2671f6568c838879b8be058bb6247c9), [`bdeb80d`](https://github.com/LTplus-AG/ifc-lite/commit/bdeb80d79443d89027a4d96879116e99dcc989a4), [`b3742d9`](https://github.com/LTplus-AG/ifc-lite/commit/b3742d9d29c3adfcbf67f573c62194547d7d172d), [`803005f`](https://github.com/LTplus-AG/ifc-lite/commit/803005f1c8d976350111c2f52a6b41b584393ca6), [`4c739be`](https://github.com/LTplus-AG/ifc-lite/commit/4c739be2aba74ad6868b6dca51dad441c6fa9903), [`f493930`](https://github.com/LTplus-AG/ifc-lite/commit/f4939309aed136979bd5cc1f95a25c2a0ebe779f), [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47), [`6722e08`](https://github.com/LTplus-AG/ifc-lite/commit/6722e08b76c4cd89d8e7e1bbd06c768a36ae93ac), [`6cbf69a`](https://github.com/LTplus-AG/ifc-lite/commit/6cbf69acb2163ab671c41df36878f4d4e490e244), [`0ceb99a`](https://github.com/LTplus-AG/ifc-lite/commit/0ceb99a36125a2dfc8775e762d9f4f9ddb69d733), [`3c2ffa6`](https://github.com/LTplus-AG/ifc-lite/commit/3c2ffa6a1bd0a04d3d73e2ea7c0fb1a2233599a9), [`d44b6c1`](https://github.com/LTplus-AG/ifc-lite/commit/d44b6c1710ee86596e96e0204785d2bf7c0940a9)]:
  - @ifc-lite/geometry@3.7.0
  - @ifc-lite/export@2.8.2
  - @ifc-lite/mutations@1.24.1
  - @ifc-lite/data@3.2.1
  - @ifc-lite/create@2.0.1
  - @ifc-lite/extensions@0.4.1
  - @ifc-lite/sdk@2.0.2
  - @ifc-lite/parser@3.15.1
  - @ifc-lite/ifcx@2.3.3
  - @ifc-lite/ids@1.15.41

## 0.10.0

### Minor Changes

- [#2036](https://github.com/LTplus-AG/ifc-lite/pull/2036) [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab) Thanks [@louistrue](https://github.com/louistrue)! - `export_ifc`'s `global_ids` allowlist reaches entities the session created, and fails closed when it matches nothing ([#2012](https://github.com/LTplus-AG/ifc-lite/issues/2012)).

  Two problems, and the second was the worse one. A mixed allowlist naming both a created and a parsed entity exported only the parsed one, because the exporter's visible-only closure could not see an overlay-created id — fixed in `@ifc-lite/export`. And an allowlist that matched **nothing** produced an empty ref set, which the export adapter reads as "no filter": asking to export one created entity wrote the entire model to disk and reported success. That now raises `ENTITY_NOT_FOUND` instead. Ids that match nothing while others do are reported in `unmatchedGlobalIds`, and the matched ones still export.

  `foldedEntityCount` also stopped double-subtracting: with created-then-deleted entities now tombstoned, only tombstones that name a store entity are deducted.

- [#2000](https://github.com/LTplus-AG/ifc-lite/pull/2000) [`084c32c`](https://github.com/LTplus-AG/ifc-lite/commit/084c32c26c82dedb32ef62d38fc60c4965c741e1) Thanks [@louistrue](https://github.com/louistrue)! - `model_diff` gains `by_content`, putting the MCP surface on the real `@ifc-lite/diff` engine ([#1891](https://github.com/LTplus-AG/ifc-lite/issues/1891)).

  Until now `model_diff` was a GlobalId set intersection: it built two sets of `node.globalId` and diffed them. It predates `@ifc-lite/diff` and never imported it, so a model re-exported from scratch read as **the entire model deleted and added** — on the surface least able to notice a wrong answer, and most likely to act on it unsupervised. On the bundled FZK-Haus fixture and its re-GUIDed re-export, that pass reports 1304 added and 1304 removed; the engine reports 117 renamed, 4 ambiguous groups, and 29 entities genuinely unresolved.

  `by_content: true` runs the engine's content-keyed matching pass and adds a `contentDiff` to the result: `scope`, the `added`/`modified`/`deleted`/`unchanged` `counts`, whole per-kind totals in `contentMatchCounts`, and the matches themselves. `duplicated`, `deduplicated` and `ambiguous` matches list every candidate on each side rather than being flattened to a number — silently collapsing "we could not tell" into a count is the one failure an unsupervised agent cannot recover from. Two caps bound the payload and neither can hide anything: `max_matches` (default 200) caps how many matches are listed, with unresolved kinds listed first and `truncatedMatches` reporting what was left out; `max_group_members` (default 20) caps how many GlobalIds each _side of one match_ lists, because a single ambiguous group in a repetitive model can hold thousands and would otherwise overflow the very context window the first cap protects. Every group reports `baseCount` / `headCount` and `baseTruncated` / `headTruncated`, computed before either cap.

  **`model_diff` now answers about the session, not about the file as parsed.** A `model_id` names a loaded session, and `entity_set_property` / `entity_set_attribute` / `entity_create` / `entity_delete` queue their edits in a mutation overlay the parsed store never sees. All three passes — per-type counts, `entityDiff`, and the new `contentDiff` — read straight through it now: tombstoned entities leave, created ones join, and edited names, descriptions, object types and property values are hashed at their new values. A created entity is read through the overlay like any other, so create-then-rename — an ordinary two-step for an agent — is hashed at the name the session ended up with, not at the one the `entity_create` payload carried. `contentDiff.pendingMutations` reports how many queued edits are in play per side (absent when there are none) and the text summary says so too. Before this, an agent that had just edited a model and asked what changed was told nothing had — created entities were missing, deleted ones were still reported as present and unchanged, and edited ones kept their old hashes. The rest of the read surface (`entity_get`, `entity_query`, …) still answers from the parsed store; `model_diff` is the tool where a pre-edit answer is not recoverable.

  **Fixes a data-loss bug in `export_ifc` / `model_save` on the way.** The MCP mutation overlay had no base to merge against — the columnar parser leaves `store.properties` empty and serves properties on demand — so `MutablePropertyView.getForEntity` answered with the edited property set and nothing else. `StepExporter` re-emits exactly that set and skips the original records, so editing one property in a pset dropped every sibling property in it on save. The overlay is now wired to the parser's on-demand extractors, as the viewer's already is.

  Deliberate limits, all reported rather than assumed:

  - **Opt-in, default off.** An `ambiguous` group has no honest scalar form, so enabling this by default would change what `counts` means for agent scripts that already call the tool. What `typeDiffs` and `entityDiff` measure is unchanged; they are only read through the mutation overlay now, as above.
  - **Data scope.** Node has no geometry pipeline here, so there is no world geometry hash and no bounding box; the handler passes `scope: 'data'` and echoes it back. Every unambiguous 1:1 match therefore reports as `renamed`, and `moved`/`reshaped` are not available.
  - **`components` is supplied**, so the engine's collision guard against a `dataHash` collision retiring an unrelated add/delete pair is live rather than inert.

  The comparison covers every `IfcObjectDefinition`, decided from the inheritance chain of every bundled schema (IFC2X3 + IFC4 + IFC4X3) rather than from whether the columnar parser's `EntityTable` happened to hold the entity — the same chain-checked extraction the CLI's `diff` uses. That is what lets `IfcTask`, `IfcActor` and other non-product objects participate at all (the table answers an empty GlobalId for them), and what keeps `IfcMaterial` and friends out, whose Name sits in the table's GlobalId column and would otherwise enter the comparison as a colliding key.

  Reading the chain from the parser's IFC4 codegen pin instead would get an IFC2X3 file wrong in both directions at once, so it does not: the pin carries no chain for the 23 IFC2X3 and 77 IFC4X3 `IfcObjectDefinition` classes outside it, which silently drops every one the `EntityTable` does not hold (`IfcMove`, `IfcSpaceProgram`, `IfcScheduleTimeControl`, …) while leaving an IFC2X3-only _resource_ class the table does hold — an `IfcSymbolStyle`, taken in because its name ends in `STYLE` — keyed on the Name in slot 0. For all 776 classes the pin does carry, both lookups agree on every verdict and on the leaf name, so no IFC4 model changes behaviour.

- [#2014](https://github.com/LTplus-AG/ifc-lite/pull/2014) [`678e90d`](https://github.com/LTplus-AG/ifc-lite/commit/678e90d93e97d2b9ec3c8de9f2713e83361cab18) Thanks [@louistrue](https://github.com/louistrue)! - **read surface**: `get_entity`, `query_entities`, `model_info` and the rest of the read tools now answer about the model as the _session_ has it, not as the file was parsed (the MCP read-after-write half of issue [#2004](https://github.com/LTplus-AG/ifc-lite/issues/2004); the playground viewer's staleness is a separate surface and that issue stays open for it).

  `MutablePropertyView` is an overlay: the parsed store's buffer and index are never touched, and the queued edits only materialise in `StepExporter` at `export_ifc` / `model_save`. Every read went straight to the store, so an agent that edited and then read back to confirm was told its edit had not happened — and the natural recovery from that is to edit again. `model_diff` was fixed in [#2000](https://github.com/LTplus-AG/ifc-lite/issues/2000); this is the rest of the surface.

  What changed, in the order an agent hits it:

  - `get_entity` / `get_entities_bulk` return the attribute and property values that were just written, resolve a created entity by the GlobalId it was given, and report a deleted one as not found instead of as present. A created entity's `attributes` are the authored positional list named from the schema, so it reads as a real entity rather than an empty one.
  - `query_entities` includes created entities, excludes deleted ones, and — the part that made folding rather than reporting the only workable answer — **matches its property filters against written values**. A query for the value an agent just wrote has to find it; a tool that merely reported "1 mutation pending" next to an empty row set would not have fixed anything.
  - `count_entities` and `model_info` count creations in and deletions out. A created `IfcWall` lands on the existing `IFCWALL` row rather than opening a second one.
  - `properties_unique` and everything else routed through `bim.*` folds too, because the fold lives in the query backend rather than in each tool.
  - `entity_set_property` / `entity_set_attribute` / `entity_delete` also resolve `global_id` against queued entities, so a `mutation_batch` can create an entity in one step and address it by GlobalId in the next.

  **Every folding payload gains `pendingMutations`** — the same number `mutation_diff` reports — and the field is _absent_, not zero, on a session with no queued edits, so a read-only caller's response shape is untouched. Folding answers "what is there now"; the field is what still separates that from "what is on disk", and nothing is written until `export_ifc` or `model_save`.

  Containment folds through the same seam. `bim.storey`, `bim.path`, `bim.contains` and `bim.decomposes` are all thin wrappers over the backend's `related()`, so folding there fixed `in_storey`, `count_entities(group_by: 'storey')`, `containment_chain` and `spatial_hierarchy` at once: a queued `IfcRelContainedInSpatialStructure` places its `RelatedElements` inside its `RelatingStructure`, a deleted relationship record stops relating its two ends (the graph carries a `relationshipId` per edge, so that is exact), and a deleted spatial entity stops containing anything. The tools that were broken were exactly the ones bypassing `bim.*` with a raw `EntityNode` on the parsed store; they no longer do.

  `model_audit` folds too — it is the tool an agent is most likely to trust, and scoring a model clean on identity while a queued `entity_create` has just duplicated a GlobalId is a pass that was never earned. Its structure, identity and naming rules all read the session.

  The MCP resources (`ifc-lite://model/{id}/manifest`, `…/entity/{globalId}`, `…/spatial-tree`) fold as well. The entity resource used to read its header off the parsed store and fill the rest from `bim.*`, so one payload reported a stale name beside freshly-written properties.

  **Deliberately not folded, and they never carry `pendingMutations` so you can tell:** `relationships` (voids, fills, groups and connections come from a parser-side extractor with no overlay seam, unlike containment), `units` and `georeferencing` (header data no mutation tool writes), and the geometry, clash and viewer tools (parsed geometry, which queued edits do not regenerate).

  `get_entities_bulk` keys its result map by GlobalId, and used to let whichever row it visited last win — the parsed store's. That contradicted `get_entity`, which prefers the entity the session created, so reading one entity and reading a hundred disagreed about the same entity after a duplicate. Both now go through one documented precedence (queued first, tombstoned never), stated once beside `findByGlobalId` and pinned by a test that fails if the two implementations drift. A GlobalId that names more than one live entity is reported in a new `ambiguousGlobalIds` array — `globalId`, every `expressIds` seen, and which one was `returned` — rather than silently resolved; the field is absent when there is no ambiguity.

  Review follow-ups in the same area, several pre-existing:

  - **Created entities are only read positionally when they are `IfcRoot` subtypes.** `entity_create` accepts any IFC class, and slots 0/2/3 are `GlobalId`/`Name`/`Description` only for a root. `entity_create('IfcPropertySingleValue', ["'Width'", …])` therefore produced an entity whose GlobalId was `Width`, which then joined the cross-model identity list: `get_entity(global_id: 'Width')` resolved to a property value and `model_diff` reported `Width` as an added entity. The header is now read only when the class derives from `IfcRoot`, resolved cross-schema.
  - **The spatial tree is one walk.** `spatial_hierarchy` and the `…/spatial-tree` resource had two, which disagreed about which `IfcProject` to hang from and about whether contained elements are children. Neither carried a visited set, so a cyclic aggregation recursed until the stack gave out — a malformed file could hang the server. Children now come from aggregation only (contained elements are reported in `elements`, once), and the walk is cycle-safe.
  - **A deleted entity answers nothing about itself.** `related`, `attributes`, `properties` and `quantities` filtered the far end of a relationship but never checked whether the _queried_ entity was tombstoned.
  - **`model_audit`'s naming score uses a product denominator.** It counted every type that was not a relationship or a property set, so `IfcCartesianPoint`, `IfcLocalPlacement` and every other geometry primitive were scored for having no Name. `dataQuality` measured how much geometry a file had rather than how well its products were named; it now uses the same "is a product" rule an untyped `query_entities` does, and reads names off the store's fast path instead of reparsing every entity.
  - **`schema_describe` resolves a class's parent in the schema that declares the class.** Subtracting the merged union's parent attribute count for `include_inherited: false` cut one attribute too many from 67 bundled classes — `IfcScheduleTimeControl` lost `ActualStart`, because IFC4 added `Identification` to `IfcControl`.
  - **Type names are IfcPascalCase** in `model_info.typeCountsTop20` and `count_entities(group_by: 'type')`, matching `model_diff.typeDiffs`; `count_entities` also honours `type` on that branch (previously ignored) and expands subtypes.
  - **`pendingMutations` is a number at every level.** `model_diff.contentDiff` published a `{ base, head }` object under the same name; the split moved to `contentDiff.pendingMutationsBySide`.
  - `bim.attributes` no longer invents `Attribute7`-style names for a created entity whose payload runs past what the schema declares.
  - The overlay is rebuilt per read — there is no revision counter to cache against, and a stale overlay is a correctness bug where a rebuild is not — so the rebuild was made cheap instead: nothing is derived in the constructor and the per-entity lookup goes straight to the view's id map. A 1,000-id `get_entities_bulk` against a 20k-entity model with 2,000 queued creates went from ~1,960ms to ~7ms (median of five).

- [#2014](https://github.com/LTplus-AG/ifc-lite/pull/2014) [`678e90d`](https://github.com/LTplus-AG/ifc-lite/commit/678e90d93e97d2b9ec3c8de9f2713e83361cab18) Thanks [@louistrue](https://github.com/louistrue)! - **model_audit / schema_describe**: both now read the IFC schema across every bundled version instead of the IFC4_ADD2_TC1 codegen pin alone (issue [#2003](https://github.com/LTplus-AG/ifc-lite/issues/2003)).

  `model_audit`'s GlobalId-uniqueness check skips any type whose inheritance chain does not reach `IfcRoot`, and the pinned lookup answers an **empty** chain for any class it has no row for: 39 IFC2X3 classes (`IfcScheduleTimeControl`, `IfcSpaceProgram`, `IfcServiceLife`, `IfcMove`, …), 80 IFC4X3 ones (`IfcCourse`, `IfcBorehole`, …) and 4 post-ADD2 IFC4 ones. The audit skipped every one of them and still scored the file on identity, so an agent was told a file was clean on a rule that had not run. It now checks them, and `duplicate-globalid` can fire on files where it previously stayed silent.

  `schema_describe` rejected those same classes with `INVALID_INPUT: Unknown IFC entity type` — for a class an agent may have just found with `query_entities` on the file it is holding. It now answers from the bundled schema union when the pin has no row, and the payload gains a `schemaSource` field: `IFC4_ADD2_TC1` when the pinned registry answered (attributes carry their EXPRESS type as before) or `bundled-schema-union` when it did not (attribute _names_ in positional order, no types — the union does not carry them, and inventing them would be worse than saying so).

  For every class the pin does carry, `schema_describe`'s answer is unchanged, `inheritanceChain` included. That is deliberate rather than incidental: the two lookups disagree on chain _content_ for 62 pinned classes because the union lets IFC4X3 win a name collision (`IfcBeam`'s supertype is `IfcBuildingElement` in IFC4 and `IfcBuiltElement` in IFC4X3, and IFC4X3 inserts `IfcFacility` above `IfcBuilding`), so the pin stays primary and the union only fills the gap. They also return their chains in opposite order — the pinned one root→leaf, the union one leaf→root, differing at `chain[0]` on 717 of the 776 — so the chain is normalised by finding the leaf by name, never by index.

- [#2033](https://github.com/LTplus-AG/ifc-lite/pull/2033) [`2716893`](https://github.com/LTplus-AG/ifc-lite/commit/2716893ac9d825fc529f3fd8164d9a6f766e87f8) Thanks [@louistrue](https://github.com/louistrue)! - **diff**: `buildDataFingerprint` and `buildComponentFingerprints` now hash a new optional `DataFingerprintInput.tag`, and it belongs to **type objects only**. A type object carries no geometry hash, so its data fingerprint is the whole of the evidence a content match has about it — and same-named types are ordinary: the Duplex sample has eight `IfcFurnitureType` entities all named `800 mm`, identical in every other hashed attribute and separable only by `Tag`. They shared one content bucket and `matchUnpairedByContent` correctly abstained on all eight. Measured on the content-matching fixture (`scripts/xmatch`), recall on geometry-less objects went from 0.468 to 1 on Duplex, 0.680 to 0.880 on AC20-FZK-Haus and 0.718 to 0.768 on a Revit export, with precision staying at 1.000 and zero false pairs throughout.

  Supply `tag` for an `IfcTypeObject` subtype and **not** for an occurrence — that is what the CLI, MCP and viewer adapters do, deciding it from the cross-schema inheritance chain. `IfcElement.Tag` is the authoring tool's own element id (Revit writes its `ElementId`), so two tools exporting one design disagree on it for every element; since `dataHash` is the content bucket key, hashing it on occurrences would break exactly the re-export matching this pass exists for. Re-tagging a type does not move the fingerprint of any element assigned to it: type assignments still project the assigned type's name and IFC class only.

  **Every cached fingerprint is invalidated.** `buildDataFingerprint` and `buildComponentFingerprints` (its `attr:core` sub-hash) return different strings for the same input than they did before, whether or not you supply a `tag` — the projection now always carries a `Tag` field. Nothing in this repo persists these values, and base and head are always fingerprinted by the same build, so a normal diff, merge or compare is unaffected. Any caller that has stored fingerprints across sessions must recompute them; comparing a pre-upgrade hash with a post-upgrade one reports everything as changed. Stored identity-map sidecars are not affected: they carry GlobalId aliases and model digests, no fingerprint values.

  **cli**: `ifc-lite diff --by-content` now tells two same-named type objects apart when they differ only in `Tag`, so a re-export whose furniture, door and window _types_ share a name no longer reports them as an unresolved ambiguous group. On the Duplex sample the command abstained on 25 of 47 geometry-less objects and now pairs all 47. Two consequences to expect: pairs you previously had to resolve by hand are now reported as `renamed`, and a type object whose `Tag` genuinely changed between the two files now reports as added and deleted rather than matched, because its content really did change. An ordinary element's `Tag` is still not compared, so nothing about occurrence matching moves. Fingerprints from this version do not compare against fingerprints from an older one; replaying an existing identity-map sidecar is unaffected, since a sidecar stores GlobalIds rather than hashes.

  The lookup also spans every bundled schema, so `Tag` is now found on IFC4X3-only type objects (`IfcRailType`, `IfcTrackElementType`, `IfcSignalType`, …). Routed through the IFC4 codegen pin it silently found nothing on those classes, which meant infrastructure models got none of the benefit above while IFC2X3 and IFC4 models got all of it.

  **mcp**: the same change to `model_diff` with `by_content: true`, from the same adapter — same-named type objects are separated by `Tag`, so an agent gets `renamed` pairs where it used to get an ambiguous group it could not act on, including on IFC4X3 infrastructure classes. `entity_set_attribute` on `Tag` now moves the fingerprint of a queued-edit **type object** (and only a type object), so `model_diff` reflects that edit instead of ignoring it. Hash values differ from previous versions, so anything an agent stored and compares across an upgrade must be recomputed.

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

- [#2024](https://github.com/LTplus-AG/ifc-lite/pull/2024) [`63905dc`](https://github.com/LTplus-AG/ifc-lite/commit/63905dc3993ad227500a0f68c406276c909eb6f5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed the remaining `GeometryProcessor` WASM handle leaks tracked in issue [#1959](https://github.com/LTplus-AG/ifc-lite/issues/1959), beyond the viewer P0 sites fixed separately. Each site now frees its handle in a `try/finally` covering every early-return and throw path, not just the happy path:

  - `@ifc-lite/mcp`: `clash_check` / `clash_matrix`'s model meshing (long-lived MCP server process, one handle per never-before-clashed model).
  - `@ifc-lite/export`: `generateLod1`'s primary and fallback processors, including the forced-meshing-failure fallback path.
  - `@ifc-lite/cli`: `diagnose-geometry`, `extract-entities --detect`, and `gym`'s lazily-created clash-channel processor — all reachable more than once per process from a long-lived host (a test harness, a REPL session) even though each is a one-shot CLI command in normal use.
  - `create-ifc-lite`: the generated React + WebGPU template's mount effect now disposes its `GeometryProcessor` on both the mid-init cancellation path and on unmount, so scaffolded projects don't inherit the leak.

  `apps/viewer/src/hooks/useIfcLoader.ts` is intentionally untouched: its processor's WASM handle is shared with `IfcParser.parseColumnar` via `getApi()`, and disposal there needs a design decision (owned-and-reused vs. freed-per-call) that has not been made yet.

- Updated dependencies [[`d42fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/d42fbf1c7a4abed637b7e80e28cbed69088bc943), [`e651699`](https://github.com/LTplus-AG/ifc-lite/commit/e651699180b791b95cbd721ad66d5f38e03eca2b), [`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f), [`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f), [`63905dc`](https://github.com/LTplus-AG/ifc-lite/commit/63905dc3993ad227500a0f68c406276c909eb6f5), [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab), [`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f), [`263c3ef`](https://github.com/LTplus-AG/ifc-lite/commit/263c3efba5baf503f192700ba7f70ce08a1dafc8), [`a2ca053`](https://github.com/LTplus-AG/ifc-lite/commit/a2ca0535c14cd1bf9d55713584766dff55430158), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841), [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab), [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841), [`dc000cf`](https://github.com/LTplus-AG/ifc-lite/commit/dc000cff25a647d2a224f34a063f84b3d2d84ca8), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`2716893`](https://github.com/LTplus-AG/ifc-lite/commit/2716893ac9d825fc529f3fd8164d9a6f766e87f8), [`620f4d2`](https://github.com/LTplus-AG/ifc-lite/commit/620f4d2100b397d33d2e61440950b7a31660dbb8), [`7261f1a`](https://github.com/LTplus-AG/ifc-lite/commit/7261f1a6a8595350d3ec400212e293a8924d57bf), [`8f139a8`](https://github.com/LTplus-AG/ifc-lite/commit/8f139a8ef44235b68c2f97c032419fa586111b62), [`ed63063`](https://github.com/LTplus-AG/ifc-lite/commit/ed63063c952bd1804ce83922da80635f03c77193)]:
  - @ifc-lite/diff@0.6.0
  - @ifc-lite/export@2.8.0
  - @ifc-lite/geometry@3.6.0
  - @ifc-lite/parser@3.13.0
  - @ifc-lite/data@3.2.0
  - @ifc-lite/mutations@1.23.0
  - @ifc-lite/sdk@2.0.0
  - @ifc-lite/create@2.0.0
  - @ifc-lite/merge@0.4.0
  - @ifc-lite/ids@1.15.38
  - @ifc-lite/viewer-core@0.2.11

## 0.9.2

### Patch Changes

- Updated dependencies [[`0cfb88b`](https://github.com/LTplus-AG/ifc-lite/commit/0cfb88b3ac3e5615c7e125c5076ea75cf2039a09), [`382fa7c`](https://github.com/LTplus-AG/ifc-lite/commit/382fa7cf97c04bad07963e25052cbaeb6c2ba7e3), [`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`87f3507`](https://github.com/LTplus-AG/ifc-lite/commit/87f3507f6fb67a3fd834a190737ea33d7e9ad661), [`6842c56`](https://github.com/LTplus-AG/ifc-lite/commit/6842c56c72065fd9f43ac282cacb766b7808c282), [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14), [`8799484`](https://github.com/LTplus-AG/ifc-lite/commit/87994844a5edb66404fa12b0719c89f5ec026c4d), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`87f3507`](https://github.com/LTplus-AG/ifc-lite/commit/87f3507f6fb67a3fd834a190737ea33d7e9ad661), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336), [`3dc3eb5`](https://github.com/LTplus-AG/ifc-lite/commit/3dc3eb56bd372ddd0e317347db1cad888dffd609)]:
  - @ifc-lite/clash@1.6.4
  - @ifc-lite/create@1.17.0
  - @ifc-lite/data@3.0.0
  - @ifc-lite/parser@3.11.0
  - @ifc-lite/export@2.7.0
  - @ifc-lite/mutations@1.21.1
  - @ifc-lite/ifcx@2.3.2
  - @ifc-lite/geometry@3.5.0
  - @ifc-lite/collab@0.4.1
  - @ifc-lite/ids@1.15.35
  - @ifc-lite/query@1.14.14
  - @ifc-lite/sdk@1.21.3

## 0.9.1

### Patch Changes

- [#1774](https://github.com/LTplus-AG/ifc-lite/pull/1774) [`8a0b09f`](https://github.com/LTplus-AG/ifc-lite/commit/8a0b09f161fffbc3302e173bd639a5aa85074e59) Thanks [@louistrue](https://github.com/louistrue)! - Harden the collab server, MCP path guard, and point-cloud decoders against abuse and hostile input.

  - collab-server: rate-limit the unauthenticated fresh-room token-mint path per client IP (authenticated admin re-mints are exempt) and cap `claimedRooms` growth (`COLLAB_MAX_CLAIMED_ROOMS`, default 100k). `X-Forwarded-For` is IGNORED by default when deriving the rate-limit IP (a spoofable header would hand every request its own bucket); set `COLLAB_TRUST_PROXY=1` (or `tokenEndpoint.trustForwardedFor`) behind a trusted reverse proxy, which then uses the LAST header entry (the hop the proxy itself appended).
  - collab-server: access-control persistence (revocations + claimed rooms) is now debounced, written atomically (temp file + rename, no torn state file on crash), and flushed on SIGINT/SIGTERM; `flush()` rejects (and the CLI exits non-zero, loudly) when the state never reached disk. Startup is fail-closed: a present-but-unreadable or malformed state file throws instead of running open, and a MISSING state file on a data dir that already has persisted rooms marks those rooms claimed (admins re-mint with their still-valid admin bearers; squatters cannot first-claim them). Revocations now persist as `jti -> exp` (the legacy `revoked: string[]` shape still loads) and are pruned once the revoked token would have expired anyway, so the deny-list stays bounded without ever evicting a live revocation. The policy moved from `bin.ts` into an exported `createAccessControl` for reuse and testing.
  - collab-server: a ref that requires human approval now refuses approvals when its reviewer allowlist is empty (previously any non-author principal could self-approve past the merge gate).
  - collab-server: metrics-token comparison hashes both sides to fixed-length digests before `timingSafeEqual`, removing the length oracle; startup without `COLLAB_TOKEN_SECRET` on a non-loopback host logs an explicit OPEN-server warning; idle rooms unload after `COLLAB_IDLE_UNLOAD_MS` (default 5 min) so long-lived deployments can't wedge at `maxRooms`.
  - mcp: the safe-path guard now also refuses shell startup/persistence files (`.bashrc`, `.zshrc`, `.profile`, `.gitconfig`, …) and the `~/.config` tree for both read and write.
  - pointcloud: E57/PCD/PLY decoders reject header-declared record/point/vertex counts (and LZF uncompressed sizes) that the actual body bytes cannot back, so a small hostile file can no longer force multi-GB allocations before the first read fails; ascii floors allow EOF-terminated final records. The PCD LZF expansion bound is format-derived (90x, above LZF's real 88x back-reference maximum, so genuinely repetitive valid files decode) plus an absolute 1 GiB uncompressed ceiling; PCD field SIZE/COUNT must be positive safe integers and the accumulated stride may not overflow. PLY element counts are parsed strictly, and list-valued properties on the vertex element (variable-length records the fixed-stride readers cannot walk) are rejected up front.

- Updated dependencies [[`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`7ef3622`](https://github.com/LTplus-AG/ifc-lite/commit/7ef36225d863ec64dfb254cf0767d4ab9d034849), [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`0d400ed`](https://github.com/LTplus-AG/ifc-lite/commit/0d400edd61a71108c2affd0923fb561affbfe9fe), [`564a800`](https://github.com/LTplus-AG/ifc-lite/commit/564a800e997322d863aac84127497ef4f8310ac3), [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`a42b8a9`](https://github.com/LTplus-AG/ifc-lite/commit/a42b8a9cfc559781575dde893b2116a5dc493732)]:
  - @ifc-lite/bcf@1.16.3
  - @ifc-lite/parser@3.9.1
  - @ifc-lite/data@2.6.0
  - @ifc-lite/export@2.5.3
  - @ifc-lite/geometry@3.2.1
  - @ifc-lite/ids@1.15.32

## 0.9.0

### Minor Changes

- [#1729](https://github.com/LTplus-AG/ifc-lite/pull/1729) [`b54f704`](https://github.com/LTplus-AG/ifc-lite/commit/b54f70478a7b92055750f11267ffe7fa47ed7da1) Thanks [@louistrue](https://github.com/louistrue)! - Review comments as BCF topics (08-review.md §8.6): registry reviews gain `GET/POST /api/v1/reviews/:id/topics` — topics bound to (entity, componentKey?) with server-derived authors, optional viewpoints, and the named-reviewers write gate. The MCP review loop matches: new `add_review_topic` tool, and `get_review_feedback` returns the topics.

### Patch Changes

- Updated dependencies [[`c1695d7`](https://github.com/LTplus-AG/ifc-lite/commit/c1695d777263483110460df767ec86ca691048ab), [`5e90494`](https://github.com/LTplus-AG/ifc-lite/commit/5e904942e3fd167d0d0e1a9c37b391d638eb6932), [`cd6c9bd`](https://github.com/LTplus-AG/ifc-lite/commit/cd6c9bda1066b7c7cda19e164d787d15b57e3483)]:
  - @ifc-lite/collab@0.4.0
  - @ifc-lite/merge@0.3.0
  - @ifc-lite/mutations@1.20.0

## 0.8.0

### Minor Changes

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer PRs surfaces:

  - **cli**: new `layer` namespace (`create`, `status`, `publish`, `diff`, `merge --preview`, `log`, `bake`, `revert`, `rebase`) and `ref` namespace (`list`, `create`, `move`, `protect`) over a local content-addressed layer store, with stable exit codes (0 clean, 2 conflicts, 3 required-check/policy failure, 4 scope violation).
  - **mcp**: draft-layer tool family — `create_draft_layer`, `draft_apply_ops` (write-time scope enforcement), `publish_layer` (publish-time claim-vs-ops verification), `diff_layer`, `dry_run_merge`, `list_conflicts`, `request_review`, `add_review_feedback`, `get_review_feedback`, `respond_to_review`.

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer store and merge hardening:

  - **cli**: `loadLayer` verifies the blake3 content address on every read (a tampered or corrupted layer file fails loudly instead of composing silently); refs.json, layer files, and draft.json are written atomically (temp file + rename); `layer publish --check <spec.ids>=<report.json>` stamps verified check evidence into the provenance manifest — pass/fail derived from the `ifc-lite ids --json` report, spec and report content-addressed; `layer merge` refuses a candidate whose declared base matches nothing on the target ref (exit 5) unless `--allow-unrelated` is passed.
  - **mcp**: `diff_layer`, `dry_run_merge`, and `list_conflicts` report `base_resolved` so agents can tell when a preview ran against an empty ancestor (the placeholder `would_fail_checks` field is gone).

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Session-scoped layer workspaces and ownership checks ([#1030](https://github.com/LTplus-AG/ifc-lite/issues/1030)): layer drafts are keyed by transport session id (private per Streamable HTTP session, disposed on session end; stdio keeps the local draft space) while published layers, refs, and reviews are process-shared so reviewers can act on them from their own sessions. `ToolContext` carries a `SessionIdentity`, drafts/reviews record their creating principal, mutating layer tools are owner-gated (reviews also visible to listed reviewers), and unknown-id error details only enumerate ids visible to the caller. `HttpTransport` enforces the same scope identity on DELETE/SSE-attach as on POST and rejects session factories that don't bind the provided session id; both in-repo factories (`@ifc-lite/mcp` CLI and `ifc-lite mcp`) bind it.

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Serialize structured entity branches (psets, quantities, classifications, materials, geometryRef) through the IFCX snapshot pipeline ([#1031](https://github.com/LTplus-AG/ifc-lite/issues/1031)): `snapshotToIfcx` folds them into namespaced attributes (`bsi::ifc::v5a::<Set>::<Name>` for psets/quantities, `ifclite::` carriers for the rest), `seedFromIfcx` re-inflates them, and `extractMinimalLayer` diffs the same flattened view so structured edits and deletions survive snapshot → seed round-trips and minimal layers. The typed `TypedPropertyValue` record is the canonical wire shape: the MCP `set_property` draft op emits it, property extraction decodes it (and skips `ifclite::` carriers), composition resolves `null` attribute opinions as removals, and `bakeLayers` preserves the persistent carriers while stripping bookkeeping.

### Patch Changes

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - The layer-diff JSON is now one shared contract: `diffStackStates`/`diffLayerStacks` (`StackDiff` shape, deterministically ordered) live in `@ifc-lite/merge`, and the CLI `layer diff` command and the MCP `diff_layer` tool consume the identical implementation — the two previously separate copies had already drifted on ordering. A byte-exact contract test pins the wire shape the review UI will consume.

- Updated dependencies [[`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`8f3fafd`](https://github.com/LTplus-AG/ifc-lite/commit/8f3fafd7cc777e60cdc006956f8336680723c440), [`a2c31a1`](https://github.com/LTplus-AG/ifc-lite/commit/a2c31a185e868d15183df8360badb001789bd978), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`a1bbd6c`](https://github.com/LTplus-AG/ifc-lite/commit/a1bbd6c209ded2da1405a8d1c816a193601ae625)]:
  - @ifc-lite/ifcx@2.3.0
  - @ifc-lite/extensions@0.4.0
  - @ifc-lite/mutations@1.19.0
  - @ifc-lite/collab@0.3.0
  - @ifc-lite/merge@0.2.0
  - @ifc-lite/geometry@3.2.0
  - @ifc-lite/clash@1.6.3
  - @ifc-lite/parser@3.8.5
  - @ifc-lite/viewer-core@0.2.10
  - @ifc-lite/ids@1.15.30

## 0.7.2

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`d0647c9`](https://github.com/LTplus-AG/ifc-lite/commit/d0647c9a1801fc03b7c5d32314e53ef922c56f2f), [`3267aaf`](https://github.com/LTplus-AG/ifc-lite/commit/3267aaf5dfe98f9550695d44c1d12644f2c04b88), [`26de705`](https://github.com/LTplus-AG/ifc-lite/commit/26de705b8608b9cd75e90411288c7ada96b3352b), [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243)]:
  - @ifc-lite/bcf@1.16.2
  - @ifc-lite/clash@1.6.2
  - @ifc-lite/create@1.16.4
  - @ifc-lite/data@2.5.2
  - @ifc-lite/export@2.5.2
  - @ifc-lite/geometry@3.1.4
  - @ifc-lite/ids@1.15.27
  - @ifc-lite/mutations@1.18.1
  - @ifc-lite/parser@3.8.2
  - @ifc-lite/query@1.14.13
  - @ifc-lite/sdk@1.21.2
  - @ifc-lite/viewer-core@0.2.9

## 0.7.1

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/bcf@1.16.1
  - @ifc-lite/clash@1.6.1
  - @ifc-lite/create@1.16.3
  - @ifc-lite/data@2.5.1
  - @ifc-lite/export@2.5.1
  - @ifc-lite/ids@1.15.26
  - @ifc-lite/parser@3.8.1
  - @ifc-lite/query@1.14.12
  - @ifc-lite/sdk@1.21.1
  - @ifc-lite/viewer-core@0.2.8

## 0.7.0

### Minor Changes

- [#1580](https://github.com/LTplus-AG/ifc-lite/pull/1580) [`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47) Thanks [@louistrue](https://github.com/louistrue)! - Plumb the IFC measure type through the property pipeline so consumers can show units (issue [#1573](https://github.com/LTplus-AG/ifc-lite/issues/1573)):

  - `@ifc-lite/data`: `Property` gains an optional `dataType?: string` carrying the raw IFC measure value type (e.g. `"IFCVOLUMETRICFLOWRATEMEASURE"`) of a typed nominal value. Additive and optional; existing consumers are unaffected.
  - `@ifc-lite/mutations`: the `PropertyExtractor` function type now carries the same optional `dataType?` per property, and `MutablePropertyView.getForEntity` preserves it through the base and mutation-merge paths, so a property's measure type survives the merge for unit display.
  - `@ifc-lite/mcp`: `geometry_volume` / `geometry_area` now resolve the volume/area symbol from the file's declared `IfcUnitAssignment` (via `@ifc-lite/parser`'s `extractProjectUnits`) instead of hardcoding `m³` / `m²`, and report the resolved symbol in a new `unit` response field. Falls back to the SI default when the store has no source buffer or declares no such unit.

### Patch Changes

- Updated dependencies [[`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47), [`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47)]:
  - @ifc-lite/parser@3.7.0
  - @ifc-lite/data@2.4.0
  - @ifc-lite/mutations@1.18.0
  - @ifc-lite/ids@1.15.24

## 0.6.0

### Minor Changes

- [#1497](https://github.com/LTplus-AG/ifc-lite/pull/1497) [`d7a3205`](https://github.com/LTplus-AG/ifc-lite/commit/d7a3205524e023f936b29ee1bc113d1d10e3b0b1) Thanks [@Blogbotana](https://github.com/Blogbotana)! - feat(parser): support opening `.ifcZIP` containers (issue [#1494](https://github.com/LTplus-AG/ifc-lite/issues/1494))

  The buildingSMART IFC container format — a zip archive wrapping a single
  `.ifc`/`.ifcxml` file — is now unwrapped transparently. New `@ifc-lite/parser`
  exports:

  - `isZipBuffer(buffer)` — cheap magic-byte check.
  - `unwrapIfcZip(buffer)` — returns the model file's bytes if `buffer` is a
    zip container, or `buffer` unchanged otherwise (safe to call
    unconditionally on every load). Throws if the archive has zero or more
    than one `.ifc`/`.ifcxml` entry rather than guessing which to load, or if
    the entry's declared uncompressed size exceeds 4 GiB (a zip-bomb guard,
    checked from the zip central directory — no decompression needed to check).
  - `unwrapIfcZipView(view)` — same contract for a Node `Buffer`/`Uint8Array`.

  `parseAuto` calls it automatically. The CLI and MCP loaders (`loadIfcFile`,
  `loadIfcModel`) unwrap before their STEP-signature check, so `ifc-lite info
model.ifcZIP` and MCP's `model_load` just work. The viewer's file picker and
  drag-and-drop now accept `.ifczip` alongside `.ifc`/`.ifcx`/`.glb`.

  The hosted Rust parsing server (`apps/server`) unwraps `.ifcZIP` too, in its
  multipart `extract_file` path (alongside the existing gzip handling), so an
  uploaded container is decompressed server-side before parsing and the viewer's
  multi-core server fast-path works for zipped uploads. It applies the same
  single-`.ifc`/`.ifcxml`-entry rule and bounds the decompressed size against the
  server's max-file-size ceiling (zip-bomb guard).

  Referenced resources inside the container (textures, documents) are not
  extracted in this pass — only the model file's bytes.

### Patch Changes

- Updated dependencies [[`218e613`](https://github.com/LTplus-AG/ifc-lite/commit/218e613b06cc5ca2a74c84f72e039b430be6caee), [`0762522`](https://github.com/LTplus-AG/ifc-lite/commit/076252241ec4201462f7fcf0555c83606de5fecd), [`d7a3205`](https://github.com/LTplus-AG/ifc-lite/commit/d7a3205524e023f936b29ee1bc113d1d10e3b0b1), [`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db), [`47bde10`](https://github.com/LTplus-AG/ifc-lite/commit/47bde10dcacddf8f99e1e6b2bf036c78c192c5ff), [`b157b48`](https://github.com/LTplus-AG/ifc-lite/commit/b157b4841bfa795f8a937a9be20c21b645757fbe)]:
  - @ifc-lite/clash@1.5.0
  - @ifc-lite/geometry@3.1.0
  - @ifc-lite/parser@3.6.0
  - @ifc-lite/export@2.5.0
  - @ifc-lite/ids@1.15.23

## 0.5.0

### Minor Changes

- [#1491](https://github.com/LTplus-AG/ifc-lite/pull/1491) [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53) Thanks [@louistrue](https://github.com/louistrue)! - feat(export): large-model GLB reliability - bounded memory, fail-closed, byte returns

  Three related hardening changes on the export surface:

  - **Bounded-memory GLB.** Inputs at or above 64 MB (native override
    `IFC_LITE_GLB_STREAM_THRESHOLD_MB`, `0` disables) are exported through a
    two-pass streaming assembler: pass 1 records per-mesh metadata only, pass 2
    re-streams and bakes vertex bytes directly into an exactly-preallocated GLB.
    Peak memory is the final artifact plus one mesh batch instead of the whole
    model's meshes plus multiple full-buffer copies - this fixes the wasm
    `RuntimeError: unreachable` / OOM on large in-browser exports. Models without
    instanceable groups produce byte-identical output; instanced models keep
    identical world geometry (rep-identity instancing is skipped above the
    threshold, content-hash dedup is kept).

  - **Fail-closed empty GLB at the boundary.** `exportGlb` now throws a typed
    `Error` whose message starts with `NO_RENDER_GEOMETRY` when the visible mesh
    set is empty, instead of returning a structurally valid but empty GLB.
    `@ifc-lite/geometry` exports `NO_RENDER_GEOMETRY` and
    `isNoRenderGeometryError(err)` to match it; the CLI and MCP map it to their
    existing tailored messages.

  - **BREAKING: sibling exporters return bytes.** `exportObj`, `exportCsv`,
    `exportJson`, `exportJsonld`, `exportIfcx`, `exportStep`, `exportMerged` and
    `exportHbjson` (wasm boundary, `IfcLiteBridge`, and `GeometryProcessor`) now
    return `Uint8Array` (UTF-8) instead of `string`, so output is no longer capped
    by the V8 max-string ceiling (~512 MB) - the same escape GLB already had.
    Decode with `TextDecoder` where a string is genuinely needed; file writers
    should write the bytes directly.

### Patch Changes

- Updated dependencies [[`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa), [`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229), [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53), [`204cab4`](https://github.com/LTplus-AG/ifc-lite/commit/204cab48f8e3b6326a8005628ed5b7174d9d694c), [`a48abac`](https://github.com/LTplus-AG/ifc-lite/commit/a48abacfacdf226702f2454859afe9abe018e029), [`3d25765`](https://github.com/LTplus-AG/ifc-lite/commit/3d25765edc2cee40268a6d5a27d4055f88f76489), [`b66ff1d`](https://github.com/LTplus-AG/ifc-lite/commit/b66ff1dd915a0ff4f60198a511adb7ed7f714079)]:
  - @ifc-lite/geometry@3.0.0
  - @ifc-lite/data@2.3.0
  - @ifc-lite/query@1.14.11
  - @ifc-lite/export@2.4.0
  - @ifc-lite/clash@1.4.1
  - @ifc-lite/parser@3.5.2
  - @ifc-lite/viewer-core@0.2.7
  - @ifc-lite/ids@1.15.22

## 0.4.1

### Patch Changes

- 24e1648: Make the Rust-backed exporters reliable on large and degenerate inputs.

  Remove the ~512 MB input cap on GLB/glTF (and the sibling OBJ, CSV, JSON, JSON-LD,
  STEP, IFCX, HBJSON exporters). They decoded the entire input IFC byte buffer into a
  single JS string via `safeUtf8Decode` before crossing into WASM, where the binding
  immediately turned it back into bytes (`content.as_bytes()`). For an input over V8's
  `0x1fffffe8` (~512 MB) string ceiling that decode threw "Cannot create a string longer
  than 0x1fffffe8 characters", so files in the 0.5 GB+ range failed before any geometry
  ran. The boundary now passes the raw `Uint8Array`/`&[u8]` straight through (matching the
  existing `exportMerged` path), which removes the cap, drops a redundant full-buffer copy
  and a UTF-8 re-encode, and is byte-faithful for non-UTF-8 input.

  Scope: this lifts the cap on the INPUT side for all exporters. GLB returns a
  `Uint8Array`, so its output also escapes the V8 ceiling; the string-returning
  exporters (OBJ/CSV/JSON/JSON-LD/STEP/IFCX/HBJSON) still cap their serialized OUTPUT
  at the same ~512 MB string limit. In-browser, the wasm32 linear-memory heap (not the
  string cap) is the practical ceiling for the very largest models.

  Fail loud on an empty GLB export. A malformed-but-parseable model (or a filter whose
  matched entities carry no triangulated geometry) produced a structurally valid GLB with
  zero meshes, which the CLI and MCP tools wrote to disk and reported as success. Both now
  reject a zero-mesh GLB with a clear error (new `countGlbMeshes` helper in
  `@ifc-lite/export`).

  Guard the GLB assembler against the glTF 32-bit buffer limit. The assembler cast every
  buffer offset and byteLength `as u32`; past 4 GiB those casts silently wrapped (release
  builds disable overflow checks) and emitted a corrupt GLB. It now sums the binary buffer
  length in `usize` and asserts the 4 GiB ceiling with a clear message instead of wrapping.

- 7c45192: Instance repeated geometry in GLB/glTF export (50-85% smaller on repetitive models).

  The from-bytes GLB assembler baked every element occurrence in full, so a model with
  hundreds of identical windows, doors, or steel parts (one IFC `RepresentationMap`
  referenced by many `IfcMappedItem`s) emitted that geometry hundreds of times. The
  exporter now reuses the same representation-identity collation the GPU/native
  instancing path uses: each repeated shape is emitted ONCE and every occurrence is
  placed with a glTF node matrix carrying its world pose.

  Each occurrence's node matrix is recomputed in f64 from the per-occurrence world
  placement, the model RTC / site-local offset the baker subtracted, and the Z-up to Y-up
  basis change, then folded against the model-wide scene centre before the single f32
  downcast. Doing the relative transform in the post-RTC baked frame (not the placement's
  pre-RTC frame) is what keeps a ROTATED occurrence correct under a non-zero site/georef
  offset — otherwise it is mis-translated by `(R - I) * rtc`, kilometres at national-grid
  coordinates. The f64 composition keeps the absolute-magnitude terms cancelling to a
  model-relative, f32-precise translation even at national-grid scale.

  Only exact-bit groups are instanced (the template's local geometry IS each occurrence's),
  so the exported per-occurrence geometry is byte-faithful; rigid-tier and any
  singular-placement groups fall back to the flat path. Two round-trip tests reconstruct
  every instanced occurrence's world geometry from `root.translation * node.matrix *
template_local` and match the baked geometry to under a millimetre — one on a real model,
  one synthetic with a rotated instance at national-grid coordinates.

  Non-instanced occurrences keep the existing self-contained `world - scene_center` vertex
  bake (no node transform), so a consumer that ignores node transforms still sees them
  correctly placed. The flat remainder is additionally content-hash deduped (byte-identical
  baked meshes share one mesh placed by a node translation), so the output never regresses
  below the prior per-occurrence baseline on models without representation-level repeats.

  Measured GLB size: C20-Institute 4.0 -> 1.3 MB (-68%), AC20-Smiley 13.0 -> 2.4 MB (-82%),
  schependomlaan 15.5 -> 7.6 MB (-51%); models with no repeats are unchanged. Output is
  byte-deterministic. The viewer's from-meshes GLB path is unaffected (it carries no
  instancing side-channel and falls back to the flat content-hash dedup).

- Updated dependencies [e6bd2dd]
- Updated dependencies [24e1648]
- Updated dependencies [f9f0784]
- Updated dependencies [7c45192]
- Updated dependencies [6eb46f1]
- Updated dependencies [775e479]
- Updated dependencies [4f76955]
- Updated dependencies [909c1b0]
- Updated dependencies [3f25a72]
  - @ifc-lite/geometry@2.13.0
  - @ifc-lite/export@2.3.0

## 0.4.0

### Minor Changes

- [#1242](https://github.com/LTplus-AG/ifc-lite/pull/1242) [`fec82b9`](https://github.com/LTplus-AG/ifc-lite/commit/fec82b9f3eea3655f92413fce82387ddce2f9722) Thanks [@louistrue](https://github.com/louistrue)! - Add Rust-backed domain-format exporters. The new `ifc-lite-export` crate is the
  source of truth for Wavefront OBJ, glTF/GLB, CSV, JSON and JSON-LD (plus a
  native-only ara3d BOS/Parquet path). They are exposed via wasm
  (`exportObj`/`exportGlb`/`exportCsv`/`exportJson`/`exportJsonld`) and
  reachable from TypeScript through `GeometryProcessor.export*` and
  `IfcLiteBridge.export*`. Geometry exporters fold per-mesh RTC origin correctly (glTF
  emits it as a node translation, keeping f32 vertex precision at georef scale).

  STEP export also supports schema conversion (`IFC2X3`/`IFC4`/`IFC4X3`/`IFC5` entity-type
  renames + attribute trimming) and a mutation bridge — `exportStep` takes a `mutations_json`
  payload (`MutablePropertyView` attribute edits + property-set synthesis: new
  `IfcPropertySingleValue`/`IfcPropertySet`/`IfcRelDefinesByProperties` entities). New Rust exporters:
  **IFC5/IFCX** (`exportIfcx` — USD-style node graph: spatial hierarchy + classes + known
  IFC5 properties) and **Merged** (`exportMerged` — combine several models into one STEP,
  id-offset + project unification).

  The CLI `export` command gains `--format obj|gltf|glb|jsonld|step|ifcx` (Rust-backed;
  `--type`/`--storey`/`--where`/`--limit` act as the isolation set — for `step` the forward
  `#`-reference closure is added so a filtered export never dangles a reference; `--schema`
  converts entity types). The MCP `export_glb` tool is unstubbed, `export_ifcx` is unstubbed,
  and a new `export_obj` tool is added (all honour an optional `type` filter).

  Also makes the wasm geometry engine usable under Node: `IfcLiteBridge.init()` now reads
  the `.wasm` bytes itself when running in Node (whose `fetch()` cannot load `file://`),
  strictly Node-gated so the browser/worker path is unchanged. This additionally fixes
  headless `clash`/geometry commands that previously failed to initialize wasm in Node.

  The viewer's GLB export now assembles the binary in Rust over the meshes it already
  holds (`GeometryProcessor.exportGlbFromMeshes`, wasm `exportGlbFromMeshes`) instead of the
  TypeScript GLTFExporter — no re-meshing, and the per-element RTC origin rides a glTF node
  translation so georef-scale models keep vertex precision.

  **BREAKING (`@ifc-lite/export`):** `GLTFExporter`, `JSONLDExporter`, and `CSVExporter`
  (+ their option types) are removed — glTF/GLB, JSON-LD, and CSV are now produced in Rust. Use
  `GeometryProcessor.exportGlb` / `exportGlbFromMeshes`, `exportJsonld`, and
  `exportCsv(bytes, mode, …)` (mode ∈ `entities`|`properties`|`quantities`|`spatial`). All in-repo
  callers (viewer GLB / command-palette / mobile / location-map / main-toolbar CSV exports, LOD1
  generator) are migrated; the Rust CSV gained the spatial-hierarchy mode to match.

### Patch Changes

- Updated dependencies [[`fec82b9`](https://github.com/LTplus-AG/ifc-lite/commit/fec82b9f3eea3655f92413fce82387ddce2f9722), [`0a0a922`](https://github.com/LTplus-AG/ifc-lite/commit/0a0a922adba1dabc56e97cc5ce0c553ab7356b3e)]:
  - @ifc-lite/geometry@2.9.0
  - @ifc-lite/export@2.0.0
  - @ifc-lite/sdk@1.20.1

## 0.3.3

### Patch Changes

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Dead-code and dependency hygiene: remove unused internal barrels/shims (clash engine-ts re-exports, collab doc barrel, sdk transport/types) and drop unused dependencies (renderer/cli: @ifc-lite/wasm; cli/mcp: @ifc-lite/encoding; mcp: @types/node out of runtime dependencies; collab: ws devDeps; data: @types/proj4). No public API changes.

- Updated dependencies [[`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`da1999f`](https://github.com/LTplus-AG/ifc-lite/commit/da1999fc6e482fa3d668b9aa98a840d2bb838112)]:
  - @ifc-lite/create@1.16.2
  - @ifc-lite/export@1.19.6
  - @ifc-lite/parser@3.2.0
  - @ifc-lite/geometry@2.6.1
  - @ifc-lite/clash@1.1.3
  - @ifc-lite/sdk@1.18.3
  - @ifc-lite/data@2.0.3
  - @ifc-lite/ids@1.15.10

## 0.3.2

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc), [`8d5bd67`](https://github.com/LTplus-AG/ifc-lite/commit/8d5bd6701dc9962c2de5e42a7462008b2b8c2885)]:
  - @ifc-lite/bcf@1.15.6
  - @ifc-lite/clash@1.1.2
  - @ifc-lite/create@1.16.1
  - @ifc-lite/data@2.0.2
  - @ifc-lite/encoding@1.14.7
  - @ifc-lite/export@1.19.5
  - @ifc-lite/geometry@2.4.1
  - @ifc-lite/ids@1.15.6
  - @ifc-lite/mutations@1.15.3
  - @ifc-lite/parser@3.1.1
  - @ifc-lite/query@1.14.10
  - @ifc-lite/sdk@1.18.1
  - @ifc-lite/viewer-core@0.2.6

## 0.3.1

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

- Updated dependencies [[`b33e1f7`](https://github.com/LTplus-AG/ifc-lite/commit/b33e1f7c4706fe4b0d850d3da782ea84267dd525), [`55fd14e`](https://github.com/LTplus-AG/ifc-lite/commit/55fd14e5017f626567b10622bb41ddac3311e70c), [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0), [`ca293ed`](https://github.com/LTplus-AG/ifc-lite/commit/ca293ed7080495b29dd555b191ae0095ff267e4b)]:
  - @ifc-lite/parser@3.1.0
  - @ifc-lite/geometry@2.3.0
  - @ifc-lite/query@1.14.9
  - @ifc-lite/mutations@1.15.2
  - @ifc-lite/export@1.19.4
  - @ifc-lite/viewer-core@0.2.5
  - @ifc-lite/data@2.0.1
  - @ifc-lite/sdk@1.17.1
  - @ifc-lite/clash@1.1.1
  - @ifc-lite/bcf@1.15.5
  - @ifc-lite/ids@1.15.5

## 0.3.0

### Minor Changes

- [#891](https://github.com/LTplus-AG/ifc-lite/pull/891) [`d6b8986`](https://github.com/LTplus-AG/ifc-lite/commit/d6b89866b4c058531ce0c5c7472a297adc6580a8) Thanks [@louistrue](https://github.com/louistrue)! - Add representation-agnostic clash detection.

  `@ifc-lite/clash` is a new package: a source-agnostic clash core (STEP/IFCX
  adapters, BVH broad phase, exact triangle-intersection narrow phase, hard /
  clearance / touch classification) with a pluggable TS reference kernel and a
  Rust/WASM kernel kept in lockstep by a differential test. Results group into a
  _manageable_ set of BCF topics (deterministic topic GUIDs, caps-with-transparency,
  framing viewpoints, A/B coloring, optional snapshots) and round-trip status back.

  Surfaced through the existing tools:

  - `@ifc-lite/clash` — `rulesFromPresets(presets, mode, clearance?, reportTouch?)` builds
    runnable rules from any preset list (the discipline matrix is this over the built-ins),
    so hosts can run a user-curated rule set.
  - `@ifc-lite/viewer` — an interactive clash panel (run detection / discipline matrix /
    presets, A/B highlight + camera framing, configurable settings & custom rules, a
    controllable BCF export with optional rendered snapshots).
  - `@ifc-lite/sdk` — a `clash` namespace (`run`, `matrix`, `group`, presets).
  - `@ifc-lite/cli` — `ifc-lite clash <file>` with `--a/--b`, `--mode`, `--matrix`,
    `--clearance`, `--bcf`.
  - `@ifc-lite/mcp` — `clash_check` (omit selectors for a whole-model self-clash)
    and `clash_matrix`.

  The discipline matrix now threads a `clearance` value onto its rules, so
  `--matrix --mode clearance --clearance N` (and the SDK/MCP equivalents) report
  violations instead of silently dropping the override.

### Patch Changes

- Updated dependencies [[`d6b8986`](https://github.com/LTplus-AG/ifc-lite/commit/d6b89866b4c058531ce0c5c7472a297adc6580a8)]:
  - @ifc-lite/clash@1.1.0
  - @ifc-lite/sdk@1.17.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/parser@3.0.0
  - @ifc-lite/export@1.19.3
  - @ifc-lite/data@2.0.0
  - @ifc-lite/create@1.15.1
  - @ifc-lite/ids@1.15.4
  - @ifc-lite/query@1.14.8
  - @ifc-lite/sdk@1.16.1
  - @ifc-lite/viewer-core@0.2.4
  - @ifc-lite/mutations@1.15.1

## 0.2.0

### Minor Changes

- [#615](https://github.com/louistrue/ifc-lite/pull/615) [`7a7cf79`](https://github.com/louistrue/ifc-lite/commit/7a7cf79c181004f9974bd303181aeeaa97d6869d) Thanks [@louistrue](https://github.com/louistrue)! - Add `@ifc-lite/mcp` — Model Context Protocol server for ifc-lite, exposing
  the BIM runtime to any MCP-aware LLM agent (Claude Desktop, Cursor,
  ChatGPT, Goose, Windsurf, Zed, custom). v0.1 ships with stdio + Streamable
  HTTP transports, scope-gated tool surface across discovery / query /
  geometry / validation (IDS + audit) / mutation / BCF / bSDD / diff /
  export / viewer, an `ifc-lite://` resource scheme, eleven pre-baked
  prompt templates, and an `ifc-lite mcp` CLI subcommand.

  The 3D viewer is a first-class workflow:
  • `viewer_open` boots the WebGL viewer in-process and swaps streaming
  adapters into the headless backend so every `bim.viewer.*` /
  `bim.visibility.*` call drives the live scene.
  • `viewer_colorize`, `viewer_isolate`, `viewer_fly_to`,
  `viewer_color_by_property`, `viewer_set_section` make agent-driven
  visualization a single tool call.
  • User picks in the browser flow back to MCP via SSE and surface as
  `notifications/resources/updated` on `ifc-lite://viewer/selection`.
  `viewer_get_selection` reads the latest pick; `viewer_wait_for_selection`
  blocks until the next click.
  • `viewer_ask` emits agent-friendly wording so the agent can request
  user permission before opening a browser tab.
  • CLI flags `--viewer`, `--viewer-port`, and `--open` automate startup.

### Patch Changes

- Updated dependencies [[`7a7cf79`](https://github.com/louistrue/ifc-lite/commit/7a7cf79c181004f9974bd303181aeeaa97d6869d)]:
  - @ifc-lite/ids@1.14.11
