# @ifc-lite/codegen

## 1.21.7

### Patch Changes

- [#15876](https://github.com/LTplus-AG/ifc-lite/pull/15876) [`3222c2a`](https://github.com/LTplus-AG/ifc-lite/commit/3222c2a076db2041915779b52419671b237cef69) Thanks [@louistrue](https://github.com/louistrue)! - Reduce operator lookups when parsing EXPRESS schemas. Line comments now end at a bare carriage return, and parser diagnostics count those lines correctly.

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Reuse schema name indexes across property edits while keeping bundled registries mutable and directly cloneable with `structuredClone` and `postMessage`. Lookups continue to respect the first matching name in registry order ([#15344](https://github.com/LTplus-AG/ifc-lite/issues/15344)).

- [#15890](https://github.com/LTplus-AG/ifc-lite/pull/15890) [`394e82e`](https://github.com/LTplus-AG/ifc-lite/commit/394e82e93dfbd7f851adf6cffc993754a5034b28) Thanks [@louistrue](https://github.com/louistrue)! - Reuse resolved EXPRESS SELECT members when generating Zod validators for types that share nested alternatives. Recursive groups retain their original member order.
- Updated dependencies [[`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/data@7.6.0

## 1.21.6

### Patch Changes

- [#15183](https://github.com/LTplus-AG/ifc-lite/pull/15183) [`144e3da`](https://github.com/LTplus-AG/ifc-lite/commit/144e3da5b2460bc0389113fe80050fffa05c7ff6) Thanks [@louistrue](https://github.com/louistrue)! - Smaller engine WASM: detach the five full EXPRESS schema registries from the core WASM bundle by looking up `SchemaSlot` declaration masks in a generated 1,021-byte `KNOWN_SCHEMA_MASKS` table and checking `IfcAsymmetricIShapeProfileDef`'s schema-varying slot instead of `EntityDecoder::attribute_index`. All public APIs, schema answers, and geometry outputs are unchanged.

- [#15100](https://github.com/LTplus-AG/ifc-lite/pull/15100) [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a) Thanks [@louistrue](https://github.com/louistrue)! - Build the schema registry once per generation instead of four times. The generated files and the returned code are unchanged.

- [#15034](https://github.com/LTplus-AG/ifc-lite/pull/15034) [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a) Thanks [@louistrue](https://github.com/louistrue)! - Carry the decoder of the generated schema registries once instead of once per IFC version.
  
  The registries of IFC2X3, IFC4 and IFC4X3 each contained the same decoder. The generator now writes it to its own file, `schema-registry-decoder.ts`, and the three registries in `@ifc-lite/parser` share one copy, which makes a bundle that holds all three about 2.3 KB smaller. The registries, the package exports and the text `generateTypeScript` returns are unchanged.
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0

## 1.21.5

### Patch Changes

- [#13973](https://github.com/LTplus-AG/ifc-lite/pull/13973) [`59b92d3`](https://github.com/LTplus-AG/ifc-lite/commit/59b92d3e9870a5889f7e6454e3c9c9d986b720f7) Thanks [@louistrue](https://github.com/louistrue)! - Resolve older IFC attribute names to their canonical Rust slots, including structural connection axes and approval fields. Reject undeclared canonical names and overlapping rename chains.
- Updated dependencies [[`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1)]:
  - @ifc-lite/data@7.3.1

## 1.21.4

### Patch Changes

- [#13804](https://github.com/LTplus-AG/ifc-lite/pull/13804) [`9909b64`](https://github.com/LTplus-AG/ifc-lite/commit/9909b64a78ce9b71c4f3299271644f170ad527b1) Thanks [@louistrue](https://github.com/louistrue)! - The Rust slot generator now reads a `moves` section in `schemas/attribute-renames.json`. Each row in it gives an older spelling of an attribute that sits at a different position in that release. Both spellings share one `SchemaSlot` that resolves per schema. This replaces the `omit` list. `IfcImageTexture::URL_REFERENCE` is now `SchemaSlot([4, 5, 5, 5, 5])` instead of `Slot(5)`, because IFC2X3 stores `UrlReference` at 4. Read through the old `Slot(5)`, an IFC2X3 record has no value there ([#13678](https://github.com/LTplus-AG/ifc-lite/issues/13678)). No runtime reader used that slot. A `moves` row whose spellings never change position fails generation.
- Updated dependencies [[`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480)]:
  - @ifc-lite/data@7.3.0

## 1.21.3

### Patch Changes

- [#13437](https://github.com/LTplus-AG/ifc-lite/pull/13437) [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.

- [#13385](https://github.com/LTplus-AG/ifc-lite/pull/13385) [`4415ced`](https://github.com/LTplus-AG/ifc-lite/commit/4415ced1bed8ee0fd73cbe34d22e787f5e9a13cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop emitting EXPRESS FUNCTIONs that no rule calls into the generated validator rules (`IfcVectorSum` was declared and never used). The IFC2X3, IFC4 and IFC4X3 `rules.ts` modules shrink by 52 lines each and no longer trip `noUnusedLocals`; validation results are unchanged.

- [#13249](https://github.com/LTplus-AG/ifc-lite/pull/13249) [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd) Thanks [@louistrue](https://github.com/louistrue)! - Emit only referenced `types`, `enums`, and `selects` imports in generated `entities.ts`, reference all imported symbols in generated `test-compile.ts`, remove the dead `_generateGeometryCategories_removed` function from `rust-generator.ts`, and regenerate the committed schema outputs.

- [#13577](https://github.com/LTplus-AG/ifc-lite/pull/13577) [`b07cdb6`](https://github.com/LTplus-AG/ifc-lite/commit/b07cdb68e0ea7be791f494e572e38e04e37f947e) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `typescript-generator.ts` into focused TypeScript type-emitter and schema-registry emitter modules under the 400-line ceiling with no public API or generated-output changes.

- [#12969](https://github.com/LTplus-AG/ifc-lite/pull/12969) [`4749f3f`](https://github.com/LTplus-AG/ifc-lite/commit/4749f3f5cae11a5c3868161524c137feaeb23f07) Thanks [@louistrue](https://github.com/louistrue)! - Compact generated Rust `IfcType` tables (with boxed `UnknownIfcType`), `SchemaSlot` declaration masks, fixed-width exact-kernel operations, and single-threaded WASM build profile (`[profile.wasm-core]` with size optimization scoped to cold crates) to reduce single-thread WASM bundle size and native parse/geometry instruction counts with zero public API or panic-telemetry changes.
- Updated dependencies [[`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c)]:
  - @ifc-lite/data@7.2.1

## 1.21.2

### Patch Changes

- [#11934](https://github.com/LTplus-AG/ifc-lite/pull/11934) [`6a43722`](https://github.com/LTplus-AG/ifc-lite/commit/6a437225a4dfc80e1110e1a6f46e02930b645561) Thanks [@louistrue](https://github.com/louistrue)! - Copy aggregate and SELECT function parameters on entry, and preserve custom-schema validation identities.

## 1.21.1

### Patch Changes

- [#11898](https://github.com/LTplus-AG/ifc-lite/pull/11898) [`659c6a0`](https://github.com/LTplus-AG/ifc-lite/commit/659c6a04b3f4f39ce749b03b8e3c6bee846aa043) Thanks [@louistrue](https://github.com/louistrue)! - Detect duplicate derived SET and BAG keys regardless of member order, including inside nested aggregates.

## 1.21.0

### Minor Changes

- [#11646](https://github.com/LTplus-AG/ifc-lite/pull/11646) [`88804a7`](https://github.com/LTplus-AG/ifc-lite/commit/88804a7468612e15a47c0febe09faccc3761742b) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/codegen` compiles the constraint side of an EXPRESS schema as well as its types. `generateValidators(source)` (CLI: `--validators <dir>`) translates every WHERE rule, DERIVE expression, FUNCTION and global RULE to TypeScript, and emits schema tables and zod 4 schemas for the authoring form of every entity and type, for the `@ifc-lite/validate` runtime. A construct it cannot compile is listed with its reason in the generated coverage, never dropped. All rules of IFC2X3 TC1, IFC4 ADD2 TC1 and IFC4X3 compile. Translator by @quotentiroler.

### Patch Changes

- [#11758](https://github.com/LTplus-AG/ifc-lite/pull/11758) [`2ee738e`](https://github.com/LTplus-AG/ifc-lite/commit/2ee738e50b0d37eed044b680811520349b110cc6) Thanks [@louistrue](https://github.com/louistrue)! - Generate smaller Rust implementations of `Clone` and `Debug` for the public IFC entity type while preserving entity names and owned unknown keywords.

- [#11658](https://github.com/LTplus-AG/ifc-lite/pull/11658) [`1e418d8`](https://github.com/LTplus-AG/ifc-lite/commit/1e418d89a56aec65a0b771266de9c30133fbebeb) Thanks [@louistrue](https://github.com/louistrue)! - Generate the IFC type surface from tokenised EXPRESS declarations and retain both IFC2X3 IfcSweptSurface WHERE rules.
- Updated dependencies [[`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16)]:
  - @ifc-lite/data@7.1.0

## 1.20.0

### Minor Changes

- [#9839](https://github.com/LTplus-AG/ifc-lite/pull/9839) [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e) Thanks [@louistrue](https://github.com/louistrue)! - The generated schema registries are about a tenth of their former size and are decoded the first time they are used in bundles that do not read the exported constant. Each `schema-registry.ts` used to be one object literal (IFC4 1.6 MB of source, IFC4X3 1.9 MB, IFC2X3 1.3 MB) that every bundle carrying it compiled and evaluated on load. It is now a compact string (each name once, each distinct attribute once, inherited attribute lists and ancestry recorded as "derived from the parent" where that is exact) that decodes to the same registry: the same keys in the same order and the same values. `SCHEMA_REGISTRY` and the lookup helpers are unchanged and stay synchronous. The new `getSchemaRegistry()` in `@ifc-lite/codegen/ifc4`, `/ifc4x3` and `/ifc2x3` returns the same object, decoding it on first call, so a bundle whose code reads only the getter carries no load-time decode. An unbundled Node import still evaluates each exported constant when its module loads, as it evaluated the object literal before (now through the faster decode): `/* @__PURE__ */` lets a tree-shaking bundler drop a constant nothing reads, it does not defer it. The parser's per-version lookup (`getSchemaRegistryForVersion`) goes through it.

- [#9866](https://github.com/LTplus-AG/ifc-lite/pull/9866) [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54) Thanks [@louistrue](https://github.com/louistrue)! - Each generated schema bundle (`@ifc-lite/codegen/ifc4`, `/ifc4x3`, `/ifc2x3`) exports `CONCRETE_RELATIONSHIP_TYPES`: every concrete `IfcRelationship` subtype of that schema as an upper-cased STEP keyword, in registry order, generated from the registry. A relationship gate can be built from it without decoding the registry.

### Patch Changes

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - Each generated `SCHEMA_REGISTRY` constant carries a marker string naming the registry and its schema that survives in a built bundle exactly where the constant does, so a bundler build can check that its startup chunks do not decode a registry at load. The registry, `getSchemaRegistry()` and the lookup helpers are unchanged.
- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b)]:
  - @ifc-lite/data@7.0.0

## 1.19.1

### Patch Changes

- [#8119](https://github.com/LTplus-AG/ifc-lite/pull/8119) [`1764bb8`](https://github.com/LTplus-AG/ifc-lite/commit/1764bb8a4658d3f7f00db1f651f6fb248aa53135) Thanks [@louistrue](https://github.com/louistrue)! - The Rust emitter now writes `IfcType::from_canonical_name` as a minimal perfect hash: a 64-bit word hash of the keyword (emitted as `canonical_name_hash`, one multiply per 8-byte word) and a small displacement table pick the one candidate type, and that type's own spelling confirms the hit. The old `match` on `&str` tested every name in turn. Generation fails if two schema names share a hash. Name resolution, the `Unknown` fallback and its CRC32 id are unchanged. Test builds also get `SUPPLEMENTAL` (the types only a supplemental schema declares) and `IfcType::CANONICAL_NAME_ARMS`, so a registry test can resolve every slot.
- Updated dependencies [[`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0)]:
  - @ifc-lite/data@6.4.0

## 1.19.0

### Minor Changes

- [#7815](https://github.com/LTplus-AG/ifc-lite/pull/7815) [`c9ec1a0`](https://github.com/LTplus-AG/ifc-lite/commit/c9ec1a0886c7c1ea18ec86d34f19c3252a15c5f0) Thanks [@louistrue](https://github.com/louistrue)! - The Rust emitter writes `IfcType::attribute_flags()` beside `attribute_names()`: one byte per attribute holding the resolved value kind, an aggregate bit and an optional bit, resolved through defined types and selects. A type name that resolves to nothing now fails generation instead of defaulting. `IfcType::attribute_index` is no longer emitted; `SchemaVersion::attribute` in `ifc-lite-core` replaces it.

- [#7859](https://github.com/LTplus-AG/ifc-lite/pull/7859) [`8e7a04c`](https://github.com/LTplus-AG/ifc-lite/commit/8e7a04c3e8834ca8eca2719846823fafe72c00b5) Thanks [@louistrue](https://github.com/louistrue)! - Emit typed Rust attribute slots (`slots.rs`): one zero-sized struct per entity with a `Slot<Kind>` const per attribute, flattened across the supertype chain, and a `SchemaSlot<Kind>` for the attributes whose position moves between IFC releases. New `--rust-slot-schema` and `--rust-slot-renames` options and the validated `schemas/attribute-renames.json` rename table.

### Patch Changes

- Updated dependencies [[`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7)]:
  - @ifc-lite/data@6.3.0

## 1.18.1

### Patch Changes

- Updated dependencies [[`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9)]:
  - @ifc-lite/data@6.0.0

## 1.18.0

### Minor Changes

- [#5014](https://github.com/LTplus-AG/ifc-lite/pull/5014) [`19af4c9`](https://github.com/LTplus-AG/ifc-lite/commit/19af4c9b5529a9052daf8a023ebe4e5144b9db2f) Thanks [@louistrue](https://github.com/louistrue)! - Generate the Rust `IfcType` discriminant universe from IFC4X3, the IFC4 family including IFC4X1, and IFC2X3 so supported legacy entity keywords retain their exact IFC names. Keep schema-version-specific attribute metadata separate and preserve the existing geometry classification mappings.

### Patch Changes

- [#4996](https://github.com/LTplus-AG/ifc-lite/pull/4996) [`6e283f0`](https://github.com/LTplus-AG/ifc-lite/commit/6e283f0fb187195aae76097dd4ee1660a20ae325) Thanks [@louistrue](https://github.com/louistrue)! - Generate crate-private IFC2X3 and IFC4 Rust registries alongside the canonical IFC4X3 registry. Exported entity attributes now use the source file's declared schema for positional names, while retaining metadata for transitional entities absent from the bundled EXPRESS inputs.
- Updated dependencies [[`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c)]:
  - @ifc-lite/data@5.0.0

## 1.17.0

### Minor Changes

- [#4218](https://github.com/LTplus-AG/ifc-lite/pull/4218) [`b5cb19a`](https://github.com/LTplus-AG/ifc-lite/commit/b5cb19ae80610107f7b3b3914efa7234dfbe4999) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Bring IFC2X3 into `@ifc-lite/codegen` ([#4202](https://github.com/LTplus-AG/ifc-lite/issues/4202)). `packages/codegen/schemas/`
  now carries `IFC2X3_TC1.exp` (the official buildingSMART express longform
  distribution) alongside the existing IFC4 and IFC4X3 schemas, and
  `generateAll()` / `pnpm generate:ifc2x3` produce
  `packages/codegen/generated/ifc2x3/` the same way the other two do — 653
  entities, 327 types, 164 enums, 46 selects, with EXPRESS attribute types,
  optionality, enum/select domains and inheritance chains, not just attribute
  names. `scripts/check-codegen-sync.mjs` regenerates it in CI and fails the
  build if the committed copy has drifted from `IFC2X3_TC1.exp`.
  
  `IFC2X3_TC1.exp` is the first schema in this repo sourced with CRLF line
  endings; committed normalized to LF (matching the other two) because a raw
  `\r` inside a multi-line `SELECT` type's underlying-type string breaks the
  generated `schema-registry.ts`'s string literal for `tsc`. It also has 12
  `SET/LIST … OF UNIQUE` occurrences — the syntax [#4212](https://github.com/LTplus-AG/ifc-lite/issues/4212) is filed against for
  IFC4/IFC4X3 — which the existing UNIQUE-stripping fix already handles
  correctly for this schema too (zero `UNIQUE` leaks into the generated
  output).
  
  `@ifc-lite/parser` gains `getSchemaRegistryForVersion('IFC2X3' | 'IFC4' |
  'IFC4X3')`, selecting the codegen-generated runtime registry by schema
  version. `getSchemaRegistryForVersion('IFC4')` returns the exact
  `SCHEMA_REGISTRY` object the package already exported, so every existing
  caller's answer is unchanged. The lookup throws rather than returning an
  empty registry if a version's `entities` map has zero keys, so a broken
  regeneration reads as a thrown error, never as a silently empty result.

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

### Patch Changes

- [#4363](https://github.com/LTplus-AG/ifc-lite/pull/4363) [`e69c9b5`](https://github.com/LTplus-AG/ifc-lite/commit/e69c9b5ac993e672ebd1e736c2b7d3997a7ac8bc) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Normalize CRLF/lone-CR line endings before parsing an EXPRESS `.exp` schema, so a schema fetched or generated fresh on Windows no longer leaks a stray `\r` into the generated TypeScript output (which breaks `tsc` on the emitted code).

- [#4468](https://github.com/LTplus-AG/ifc-lite/pull/4468) [`78905e6`](https://github.com/LTplus-AG/ifc-lite/commit/78905e6866c33d97f6ee7e39e35c3f86d9121ae2) Thanks [@louistrue](https://github.com/louistrue)! - express-parser: strip an EXPRESS element qualifier from every aggregate shape, not only the numerically bounded one ([#4212](https://github.com/LTplus-AG/ifc-lite/issues/4212)).
  
  `UNIQUE` and `OPTIONAL` in front of an aggregate's element type (`LIST [1:?] OF UNIQUE IfcGridAxis`) constrain the elements; they are not part of the element type name and have no TypeScript equivalent. [#3565](https://github.com/LTplus-AG/ifc-lite/issues/3565) dropped them in `parseNestedCollection`, but `parseAttribute` only reached that function when the aggregate carried numeric bounds. A symbolic bound (`LIST [1:Dim] OF UNIQUE X`), no bound at all (`LIST OF UNIQUE X`), or an `OPTIONAL UNIQUE` element qualifier fell to a string-replace fallback that carried the qualifier into `attr.type` verbatim, so the emitter wrote `UNIQUE X[]` into the entity interface and `type: 'UNIQUE X'` into `schema-registry.ts`, where it sits inside a string literal that no typecheck reads. Aggregate bounds are now matched loosely and only become `arrayBounds` when both ends are numeric, and every element type goes through `parseNestedCollection`.
  
  The three schemas committed in this package (IFC2X3_TC1, IFC4_ADD2_TC1, IFC4X3) use numeric bounds for all 36 of their `OF UNIQUE` occurrences (12, 11 and 13), so their regenerated output is byte identical. The fix matters for any other `.exp` fed to the CLI.
- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb)]:
  - @ifc-lite/data@4.1.0

## 1.16.0

### Minor Changes

- [#4041](https://github.com/LTplus-AG/ifc-lite/pull/4041) [`faf2946`](https://github.com/LTplus-AG/ifc-lite/commit/faf294674d88050501c3f0737cae555555b9ea5b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Export `@ifc-lite/codegen`'s generated schema hierarchy so type-membership questions ("is this entity a subtype of X?") can be answered from the actual EXPRESS `SUBTYPE OF` chain instead of a string test on the type name.
  
  `@ifc-lite/codegen` now ships its generated `ifc4` and `ifc4x3` bundles (`SCHEMA_REGISTRY`, entity/type/enum/select interfaces, serializers) as `@ifc-lite/codegen/ifc4` and `@ifc-lite/codegen/ifc4x3` subpath exports, and adds `isSubtypeOf` / `isSubtypeOfAny` / `isProperSubtypeOf` / `isProperSubtypeOfAny` helpers built on each bundle's `inheritanceChain`.
  
  `@ifc-lite/ids`'s `isNonRootedClassifiableResourceType` (deciding whether an entity can carry classifications via `IfcExternalReferenceRelationship`) and `@ifc-lite/export`'s LOD0 generator (excluding materials from candidate elements) now use these helpers instead of pinned `startsWith`/`endsWith`/`includes` string tests on the type name — the pattern behind three separate one-string-test-wrong-at-a-different-edge incidents in as many days.

### Patch Changes

- [#4005](https://github.com/LTplus-AG/ifc-lite/pull/4005) [`2ac2d03`](https://github.com/LTplus-AG/ifc-lite/commit/2ac2d03b874bd9f58637c8c8d194b8f8a9e563af) Thanks [@louistrue](https://github.com/louistrue)! - Generate a canonical-first Rust type lookup without duplicating the finite match, preserving Unicode case normalization and unknown-type identifiers.

## 1.15.12

### Patch Changes

- [#3565](https://github.com/LTplus-AG/ifc-lite/pull/3565) [`140a6d8`](https://github.com/LTplus-AG/ifc-lite/commit/140a6d8541224341835c98028dc75e6a5ccd605d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the EXPRESS code generator dropping a `UNIQUE` collection constraint into
  the element type instead of stripping it.
  
  EXPRESS allows `UNIQUE` directly in front of a collection's element type
  (e.g. `LIST [1:?] OF UNIQUE IfcGridAxis`, real syntax from `IfcGrid.UAxes` in
  both `IFC4_ADD2_TC1.exp` and `IFC4X3.exp`) — it constrains the collection's
  elements, it is not part of the element type name. `parseNestedCollection`
  never stripped it, so the parsed attribute type carried the leftover keyword
  verbatim (`type: 'UNIQUE IfcGridAxis'`), and a collection nested one level
  under a `UNIQUE` (`LIST [1:?] OF UNIQUE LIST [1:2] OF IfcLengthMeasure`)
  fell through the "ends with Measure" heuristic entirely and lost an array
  dimension (`number[]` instead of `IfcLengthMeasure[][]`).
  
  Eight IFC4 attributes and two additional IFC4X3-only attributes were affected
  (`IfcTypeProduct.RepresentationMaps`, `IfcGrid.{UAxes,VAxes,WAxes}`,
  `IfcIndexedPolygonalFaceWithVoids.InnerCoordIndices`, `IfcPath.EdgeList`,
  `IfcPolyLoop.Polygon`, `IfcPropertyEnumeration.EnumerationValues`,
  `IfcPropertyTableValue.DefiningValues`, `IfcVirtualGridIntersection.IntersectingAxes`,
  `IfcStructuralLoadConfiguration.Locations`, plus IFC4X3's
  `IfcTriangulatedFaceSet.Faces` and `IfcIndexedPolygonalTextureMap.InnerTexCoordIndices`).
  `packages/codegen/generated/ifc4/entities.ts` and `generated/ifc4x3/entities.ts`
  carried the bug outright (invalid TypeScript, e.g. `UAxes: UNIQUE IfcGridAxis[];`);
  `packages/parser/src/generated/entities.ts` had it hand-patched to valid syntax
  in one prior commit without ever touching the generator, so
  `schema-registry.ts` — which carries the same attribute type as a plain
  string, so `tsc` never flagged it — kept shipping `type: 'UNIQUE IfcGridAxis'`
  as runtime metadata in every published `@ifc-lite/parser` release.
  
  Regenerated and committed `packages/codegen/generated/{ifc4,ifc4x3}/{entities,schema-registry}.ts`
  and `packages/parser/src/generated/{entities,schema-registry}.ts` to match the
  fixed generator; a fresh regeneration against the committed `.exp` schemas is
  now byte-identical to what's committed.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.
- Updated dependencies [[`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0)]:
  - @ifc-lite/data@4.0.0

## 1.15.11

### Patch Changes

- [#3069](https://github.com/LTplus-AG/ifc-lite/pull/3069) [`f449776`](https://github.com/LTplus-AG/ifc-lite/commit/f4497765cb4e17828ff6ca6b52fb8a96caa2f81f) Thanks [@louistrue](https://github.com/louistrue)! - Stop the generated schema registry answering for `Object.prototype` members.
  
  `SCHEMA_REGISTRY.entities` is a plain object literal, so `in` and `obj[key]`
  both reach the prototype chain. `getEntityMetadata('constructor')` returned
  the `Object` constructor. Two exported guards were wrong as a result:
  
  - `isInstantiable('constructor')` was `true`. Its own docblock says it exists
    to stop authoring code writing an abstract class into an exported file.
  - `normalizeIfcTypeName` returned the string `"Object"` for `constructor`, and
    `undefined` for `__proto__` from a signature declaring `string`.
  
  `isKnownType('constructor')` was already `false` and is unchanged. It is worth
  naming, because the guard that reads as looser was the one answering correctly,
  and the guard documented as the strict authoring boundary was the one letting
  it through.
  
  `isKnownEntity` had the same defect and now delegates to `getEntityMetadata`
  rather than repeating the lookup.
  
  The same generator emits a second registry with the same defect, also fixed:
  `getTypeId('constructor')` returned the `Object` constructor from a signature
  declaring `number | undefined`.
- Updated dependencies [[`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729)]:
  - @ifc-lite/data@3.4.1

## 1.15.10

### Patch Changes

- [#2852](https://github.com/LTplus-AG/ifc-lite/pull/2852) [`3c5557b`](https://github.com/LTplus-AG/ifc-lite/commit/3c5557bad1dce0d0f27166184452353fded3209c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `generateAll()` named the IFC4X3 schema file as `IFC4X3_ADD2.exp`, but the
  schema actually shipped in `schemas/` is `IFC4X3.exp`. The function does not
  throw or exit non-zero when a named schema file is missing — it logs a
  warning and moves on — so calling `generateAll()` silently produced only the
  `ifc4/` output directory and skipped `ifc4x3/` entirely, with no error to
  signal that a whole schema had gone missing.
  
  `generateAll()` is not exercised by any script in this repo (the package.json
  `generate:ifc4x3` script calls the CLI directly with an explicit path), so the
  mismatch was invisible here, but it is exported from the package's public API
  for anyone using `@ifc-lite/codegen` as a library.
  
  Fixed the filename and added a regression test that runs `generateAll()`
  against the real `schemas/` directory and asserts both output directories are
  produced.
- Updated dependencies [[`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2)]:
  - @ifc-lite/data@3.4.0

## 1.15.9

### Patch Changes

- [#2359](https://github.com/LTplus-AG/ifc-lite/pull/2359) [`7ee619f`](https://github.com/LTplus-AG/ifc-lite/commit/7ee619f8c6a7490982136d5677674f4f6355a568) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two corrupted cells in the generated CRC32 lookup table (index 111 and 245), which were hand-typed literals that had silently drifted from the correct reflected CRC-32 (polynomial `0xEDB88320`) values. `packages/codegen` now renders this table from a single `buildCRC32Table()` source of truth in both its TypeScript and Rust templates instead of hand-typing a second copy, so the two cannot diverge again.

  The 256-entry `TYPE_IDS` map shipped for every named entity in the schema was never affected — those ids are computed with the correct table at generation time. The corruption only affected `crc32Hash()` / `crc32_hash()` at runtime for entity keywords that are NOT in the map, i.e. the `IfcType::from_str` `Unknown(crc32_hash(...))` fallback reached for unrecognized/vendor-extension entity keywords, which could get a silently wrong stable id for names whose hash computation happened to touch one of the two corrupted cells.

  `packages/codegen/generated/ifc4/type-ids.ts`, `packages/parser/src/generated/type-ids.ts`, `rust/core/src/generated/schema.rs`, and `packages/codegen/generated/ifc4x3/type-ids.ts` were all regenerated to correct the same two cells; each diff is exactly those two constants. The `ifc4x3` copy (see the companion changeset) is not imported by `packages/parser` or `rust/core`, so it had no runtime reader today, but it is a checked-in generated artifact and now matches the canonical table like the other three.

  `formatCRC32TableLiteral()` now validates `perLine` and throws for a zero, negative, or non-integer value instead of silently producing a broken or extremely slow result. No caller passes a non-default `perLine` today, so this is a hardening of the exported helper's contract rather than a behavioral fix to generated output — with the default (`perLine = 6`), this hardening by itself leaves the four regenerated artifacts above unchanged.

- [#2359](https://github.com/LTplus-AG/ifc-lite/pull/2359) [`7ee619f`](https://github.com/LTplus-AG/ifc-lite/commit/7ee619f8c6a7490982136d5677674f4f6355a568) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a fourth checked-in copy of the corrupted CRC32 lookup table (index 111 and 245, see the earlier CRC32 table-corruption changeset) that the prior regeneration missed: `packages/codegen/generated/ifc4x3/type-ids.ts`. Its generator (`packages/codegen/src/type-ids-generator.ts`, run via `pnpm generate:ifc4x3`) already rendered the table from `formatCRC32TableLiteral()`/`buildCRC32Table()`, the single source of truth — the file itself simply hadn't been re-run after that fix landed, so it still shipped the two hand-typed-wrong cells.

  This artifact is not imported by `packages/parser` or `rust/core` (unlike the sibling `generated/ifc4/type-ids.ts`, which is copied into `packages/parser/src/generated/`), so its `TYPE_IDS` map and its `crc32Hash()` runtime fallback were not reachable from any current runtime code path. Regenerating it corrects the checked-in artifact so it matches the canonical table and stays correct if it is ever consumed.

  Regenerated diff is exactly the two constants (index 111 and 245), no unrelated churn. Added a test (`packages/codegen/test/type-ids-generator.test.ts`) that reads both checked-in `generated/ifc4/type-ids.ts` and `generated/ifc4x3/type-ids.ts` from disk and asserts their `CRC32_TABLE` matches `buildCRC32Table()` in all 256 cells, so a regenerated-but-not-committed (or committed-but-stale) artifact can't silently drift from the generator again.

- Updated dependencies []:
  - @ifc-lite/data@3.2.4

## 1.15.8

### Patch Changes

- [#2202](https://github.com/LTplus-AG/ifc-lite/pull/2202) [`78842af`](https://github.com/LTplus-AG/ifc-lite/commit/78842af76d0c7534a202bad8e652bb45e66a412d) Thanks [@louistrue](https://github.com/louistrue)! - The Rust generator now emits the schema catalog and each entity's attribute names.

  `IfcType::ALL` (re-exported as `ifc_lite_core::IFC_TYPES`) is every entity the
  EXPRESS schema declares: the enum is exhaustive but not enumerable, so anything
  reasoning about the whole schema previously had to re-parse the EXPRESS file or
  scrape the generated source.

  `attribute_names()` / `attribute_index(name)` come from the same inheritance-aware
  walk the TypeScript generator uses, so a positional index can be looked up by name
  instead of hardcoded with a comment beside it.

  Also emits two attributes the committed Rust file carried but the generator never
  produced, so regenerating no longer silently drops them.

- Updated dependencies [[`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47)]:
  - @ifc-lite/data@3.2.1

## 1.15.7

### Patch Changes

- Updated dependencies [[`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f)]:
  - @ifc-lite/data@3.0.0

## 1.15.6

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a)]:
  - @ifc-lite/data@2.5.2

## 1.15.5

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- [#1678](https://github.com/LTplus-AG/ifc-lite/pull/1678) [`a90182b`](https://github.com/LTplus-AG/ifc-lite/commit/a90182bac110fdd4c15b8b51866e31deefc0378e) Thanks [@louistrue](https://github.com/louistrue)! - Package metadata hygiene: correct the @ifc-lite/codegen license field to MPL-2.0 (the source has always carried MPL headers; the MIT value was a scaffolding accident) and give it a files allowlist so the npm tarball ships dist, schemas, and README instead of the whole package directory. Add the missing publishConfig, homepage, and bugs fields to codegen, embed-protocol, embed-sdk, and wasm, and homepage/bugs to create-ifc-lite, matching the rest of the workspace.

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/data@2.5.1

## 1.15.4

### Patch Changes

- [#1151](https://github.com/LTplus-AG/ifc-lite/pull/1151) [`bfd9004`](https://github.com/LTplus-AG/ifc-lite/commit/bfd9004daa17f481a7b33b5c3c11f620e6cd894d) Thanks [@louistrue](https://github.com/louistrue)! - De-duplicate the STEP serializer into a single source of truth. The
  schema-agnostic STEP serialization logic (`serializeValue`, `generateHeader`,
  `parseStepValue`, `ref`/`enumVal`/`isEntityRef`/`isEnumValue`, and the
  registry-injected `toStepLineWithRegistry` / `generateStepFileWithRegistry`)
  previously existed as four hand-synced copies — the codegen template plus three
  generated `serializers.ts` files — which had already silently drifted (the
  runtime copy carried a `?? []` hardening the template lacked). It now lives once
  in `@ifc-lite/data`; the per-schema bundles (parser runtime + codegen outputs)
  are thin re-exports that only bind their own `SCHEMA_REGISTRY` to the
  registry-coupled helpers, so the copies can never diverge again. A codegen test
  asserts the generated bundle stays a thin re-export rather than re-inlining
  logic.

  Also fixes the broken `generate:ifc4` script (it pointed at a non-existent
  `schemas/IFC4.exp`; the real file is `schemas/IFC4_ADD2_TC1.exp`). No public
  behaviour change: `@ifc-lite/parser` re-exports the same serializer symbols as
  before; `@ifc-lite/data` gains the shared primitives; `@ifc-lite/codegen` now
  declares `@ifc-lite/data` as a dependency since the generated bundle imports it.

- [#1143](https://github.com/LTplus-AG/ifc-lite/pull/1143) [`248f2c0`](https://github.com/LTplus-AG/ifc-lite/commit/248f2c09a4d61fa27dfeaba5511a2a641d4cd278) Thanks [@louistrue](https://github.com/louistrue)! - Preserve source IFC HEADER fields on round-trip export. Re-exporting an
  imported file previously regenerated a fresh ifc-lite header, silently dropping
  the source `FILE_DESCRIPTION` items (any `ViewDefinition [...]` label and vendor
  identifier / coordinate-reference strings) and flattening the exact
  `FILE_SCHEMA` token (e.g. `IFC4X3_ADD2` → `IFC4X3`, which some toolchains
  reject).

  The parser now captures the verbatim HEADER onto a new
  `IfcDataStore.sourceHeader` (`IfcSourceHeader`, exported from `@ifc-lite/data`;
  parser also exports `parseSourceHeader`), threaded through the worker transport.
  `StepExporter` reproduces the source `FILE_DESCRIPTION` items and the exact
  `FILE_SCHEMA` token when not converting schemas, falling back to parsing the
  source bytes for cache-restored stores. Provenance stays honest:
  `preprocessor_version` is set to `ifc-lite` while the source authoring tool is
  kept as `originating_system`, and when mutations exist exactly one
  `Re-exported by ifc-lite, N modification(s)` item is appended without removing
  the source items. `generateHeader` now accepts description/author/organization
  arrays plus a free-form schema token and STEP-escapes all fields; it also emits
  a properly parenthesised `FILE_DESCRIPTION` list (the prior single-string form
  was malformed STEP). Created-from-scratch (`IfcCreator`) and federated/merged
  exports are unaffected — they keep their own provenance headers by design.

- Updated dependencies [[`bfd9004`](https://github.com/LTplus-AG/ifc-lite/commit/bfd9004daa17f481a7b33b5c3c11f620e6cd894d), [`248f2c0`](https://github.com/LTplus-AG/ifc-lite/commit/248f2c09a4d61fa27dfeaba5511a2a641d4cd278), [`ddae2b0`](https://github.com/LTplus-AG/ifc-lite/commit/ddae2b0024f071d00f9e6e4b77e0be3965412ec3)]:
  - @ifc-lite/data@2.1.0

## 1.15.3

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

## 1.15.2

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

## 1.15.1

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

## 1.15.0

### Minor Changes

- [#354](https://github.com/louistrue/ifc-lite/pull/354) [`3f212f1`](https://github.com/louistrue/ifc-lite/commit/3f212f1e24b896cbc6ff63444c02635a1128ba3f) Thanks [@louistrue](https://github.com/louistrue)! - Replace hardcoded IFC schema with codegen from EXPRESS schema, adding full type entity support (776 entities)

## 1.14.3

## 1.14.2

## 1.14.1

## 1.14.0

## 1.13.0

## 1.12.0

## 1.11.3

## 1.11.1

## 1.11.0

## 1.10.0

## 1.9.0

## 1.8.0

## 1.7.0

## 1.2.1

### Patch Changes

- Version sync with @ifc-lite packages
