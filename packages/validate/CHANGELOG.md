# @ifc-lite/validate

## 0.3.0

### Minor Changes

- [#15664](https://github.com/LTplus-AG/ifc-lite/pull/15664) [`dd22590`](https://github.com/LTplus-AG/ifc-lite/commit/dd225903d7b94f06919df2b6540ec86e1ace9cff) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite validate --verified` checks an IFC file with the formally verified Rattle engine natively on Linux x64, or cross-platform on macOS and Windows via Docker / WSL2 (`--rattle-docker <image>` / `IFC_LITE_RATTLE_DOCKER` running `--network=none --read-only --platform=linux/amd64`). It covers attribute counts, mandatory and derived attributes, sign rules, GlobalId form, `INVERSE`, `UNIQUE`, `IfcShapeModel.WR11`, the single project rule and local placements. With the optional `ifc-where` and `ifc-type` programs it also evaluates 1,403 of 1,404 entity `WHERE` rules of IFC4 and IFC4X3 (651/652 IFC4, 752/752 IFC4X3) and checks every attribute value against its declared type. Each finding carries its byte range, and the report names the file's SHA-256, transport, programs used and the rules outside their coverage. `@ifc-lite/validate/rattle` offers the same engine to Node code alongside `installRattleBinaries`, `verifyRattleManifest`, and `compareWithJsValidator`. Pass `--rattle-verify-sums <SHA256SUMS>` to pin and verify binaries before execution, install the optional `@ifc-lite/rattle-linux-x64` package, or use `--rattle-bin` / `IFC_LITE_RATTLE_BIN` / `~/.cache/ifc-lite/rattle-bin`.

### Patch Changes

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

- [#15826](https://github.com/LTplus-AG/ifc-lite/pull/15826) [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce) Thanks [@louistrue](https://github.com/louistrue)! - When a STEP file repeats an express ID, the last record wins. Columnar parsing reports discarded records through `onDiagnostic` and `console.warn`. IDS applicability checks, SDK queries and relationship lookups, and MCP GlobalId lookups now use only the surviving records.
  
  STEP export skips raw source passthrough for repeated IDs, writes each ID once and warns about dropped records. EXPRESS validation checks the last record and still reports `duplicate-id`.
- Updated dependencies [[`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/encoding@2.6.1

## 0.2.0

### Minor Changes

- [#13610](https://github.com/LTplus-AG/ifc-lite/pull/13610) [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0) Thanks [@louistrue](https://github.com/louistrue)! - A STEP record that holds more than 256 attributes, or more than 16,777,216 values counting every list member, is refused with an error that names it and the limit. The Rust decoder and the TypeScript readers refuse at the same width, and the Rust decoder counts the record with its other refused records. No IFC entity has more than 27 attributes, and one face set may still hold about 4 million triangles. `@ifc-lite/encoding` exports the check as `stepRecordWidthRefusal`.
  
  Breaking for a record over either limit: copying it in `@ifc-lite/create` and `readStepRecord` in `@ifc-lite/validate` now throw, and so does `planSectionExport` in `@ifc-lite/wasm` for a file that holds one.

### Patch Changes

- [#14662](https://github.com/LTplus-AG/ifc-lite/pull/14662) [`21dd95a`](https://github.com/LTplus-AG/ifc-lite/commit/21dd95a4576447897c05427aab9c30f5df04ae79) Thanks [@louistrue](https://github.com/louistrue)! - Clearer validation messages that show the actual value. A `GlobalId` finding now says how many characters the value has, or which character is not allowed. A derived attribute's finding shows what the record holds in place of `*`. Findings for abstract entity types and unset mandatory attributes name the type or attribute and what is expected. Rule ids are unchanged.
- Updated dependencies [[`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0)]:
  - @ifc-lite/encoding@2.6.0

## 0.1.4

### Patch Changes

- [#14281](https://github.com/LTplus-AG/ifc-lite/pull/14281) [`ee07486`](https://github.com/LTplus-AG/ifc-lite/commit/ee074867ea331e666b101b4bfb3001ec82b0f078) Thanks [@goodguy1963](https://github.com/goodguy1963)! - Count Unicode code points when validating EXPRESS string widths without allocating an array.

- [#14244](https://github.com/LTplus-AG/ifc-lite/pull/14244) [`af1ff4f`](https://github.com/LTplus-AG/ifc-lite/commit/af1ff4f827954b9131005539361205833d7a2fc7) Thanks [@louistrue](https://github.com/louistrue)! - Speed up uniqueness checks for large sets of references and simple values, reuse resolved attributes during validation, and identify UNIQUE constraints in invalid aggregate messages.

## 0.1.3

### Patch Changes

- [#13475](https://github.com/LTplus-AG/ifc-lite/pull/13475) [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#13385](https://github.com/LTplus-AG/ifc-lite/pull/13385) [`4415ced`](https://github.com/LTplus-AG/ifc-lite/commit/4415ced1bed8ee0fd73cbe34d22e787f5e9a13cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop emitting EXPRESS FUNCTIONs that no rule calls into the generated validator rules (`IfcVectorSum` was declared and never used). The IFC2X3, IFC4 and IFC4X3 `rules.ts` modules shrink by 52 lines each and no longer trip `noUnusedLocals`; validation results are unchanged.
- Updated dependencies [[`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1)]:
  - @ifc-lite/encoding@2.5.1

## 0.1.2

### Patch Changes

- [#11934](https://github.com/LTplus-AG/ifc-lite/pull/11934) [`6a43722`](https://github.com/LTplus-AG/ifc-lite/commit/6a437225a4dfc80e1110e1a6f46e02930b645561) Thanks [@louistrue](https://github.com/louistrue)! - Copy aggregate and SELECT function parameters on entry, and preserve custom-schema validation identities.

## 0.1.1

### Patch Changes

- [#11898](https://github.com/LTplus-AG/ifc-lite/pull/11898) [`659c6a0`](https://github.com/LTplus-AG/ifc-lite/commit/659c6a04b3f4f39ce749b03b8e3c6bee846aa043) Thanks [@louistrue](https://github.com/louistrue)! - Detect duplicate derived SET and BAG keys regardless of member order, including inside nested aggregates.

## 0.1.0

### Minor Changes

- [#11647](https://github.com/LTplus-AG/ifc-lite/pull/11647) [`8268671`](https://github.com/LTplus-AG/ifc-lite/commit/8268671a8f9d6e08c9842642f2f0fc2a7aeafe08) Thanks [@louistrue](https://github.com/louistrue)! - Run generated IFC schema rules on parsed models or STEP text and return structured validation findings in browsers and Workers.
