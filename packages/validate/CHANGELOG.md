# @ifc-lite/validate

## 0.5.0

### Minor Changes

- [#16175](https://github.com/LTplus-AG/ifc-lite/pull/16175) [`a8e16d3`](https://github.com/LTplus-AG/ifc-lite/commit/a8e16d3b5801ce8a1a90a967e50b2eb6173c0196) Thanks [@louistrue](https://github.com/louistrue)! - Support `ifc-rattle` v0.3.0 (`ifc-schema-check`) alongside `ifc-certify` from earlier releases, and handle v0.3.0 exit status `65` (`NOT SUPPORTED`) as `not-evaluated` while keeping the pre-check and checksum pinning intact.

### Patch Changes

- [#16217](https://github.com/LTplus-AG/ifc-lite/pull/16217) [`22475ea`](https://github.com/LTplus-AG/ifc-lite/commit/22475eacaf0675de8a8c780843e992e23972b81f) Thanks [@louistrue](https://github.com/louistrue)! - `DEFAULT_RATTLE_DOCKER_IMAGE` now pins the fixed `ghcr.io/ltplus-ag/ifc-lite-rattle:v0.3.0` release image instead of `:latest`, which did not exist on GHCR until 2 January 2027.

## 0.4.0

### Minor Changes

- [#16158](https://github.com/LTplus-AG/ifc-lite/pull/16158) [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` now leaves a file open when it contains characters that the check does not support yet. This search is ordinary code in the CLI and in `@ifc-lite/validate`, not part of the programs. The file gets exit code `2`, no finding, and a message that says what to do. A CI job that expects `0` can start to fail for such files. Please update if you rely on `--verified`, and check your files again.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified --rattle-docker` now checks the entity `WHERE` rules and the attribute types. It never read the rule tables that the image carries, so a file that breaks such a rule was reported as valid. The tables are copied out of a container that is created but never started, and `--rattle-verify-sums` covers them.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `--rattle-verify-sums` now checks the programs of a Docker image too. Before, together with `--rattle-docker` it compared at most the rule tables, never the programs, and the report still gave the hashes of the manifest as those of the programs. Results of such runs say nothing about which programs ran. Now the programs and tables are copied out of the image and compared before any program starts. A difference or a missing entry is an error.
  
  `attestation.binariesUsed` holds only hashes computed from the programs' own bytes, also without a manifest; it was `docker:<image>` before. The new `attestation.dockerImageId` names the image that was checked. Every program runs from this id, so a tag that moves in the meantime has no effect, and an `ENTRYPOINT` in the image is ignored.

- [#16158](https://github.com/LTplus-AG/ifc-lite/pull/16158) [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` reads the strings in the file header. The check programs do not, so a malformed string there gave `0` before. Now it is an open check (`STEP header strings`) with its record, its bytes and its text, and the file gives exit code `2`. The check also stays open when the end of the header is not found.
  
  In the header, a character that is written directly in UTF-8 is a note (`headerNote`) that leaves the file valid. With level `4;1` to `4;3` in `FILE_DESCRIPTION`, it is accepted there without a note.
  
  A string in the DATA section whose only fault is a line break, a tab or another control character other than a zero byte is no longer reported as an error. It is an open check (`STEP strings`), and the file gives exit code `2` unless it has another error.
  
  For IFC4 and IFC4X3, `attestation.notCovered` now names each type, rule and limit that the check programs do not check, such as the 255 characters of `IfcLabel`, instead of whole rule families.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` reports each malformed STEP string in the DATA section, such as `'a\b'`, as a finding with the rule `string-syntax`, its record, its bytes and its text. The file gives exit code `1`. This covers IFC2X3 and any file that is checked against an EXPRESS schema passed by the caller, where such a string gave `0` before. Without `ifc-certify`, or without the schema for IFC2X3, the strings are listed as an open check.
  
  A string whose only fault is a character written directly in UTF-8, such as `ü` instead of `\X2\00FC\X0\`, is not reported as an error. `ifc-certify` does not accept these characters, so the strings are an open check that names the character and its escape, and the file gives exit code `2` unless it has another error.

- [#16158](https://github.com/LTplus-AG/ifc-lite/pull/16158) [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite validate`, with and without `--express`, now answers `NOT EVALUATED` with exit code `2` for a file that it cannot read completely: when the file contains characters that the checks do not support yet, or when records were skipped. The answer names the reason and the way out. Until now only `--express` and `--verified` used the code `2`. Scripts that accept only `0` stop on such a file. In JSON, `entityCount` can be `null` when the whole file stays open.
  
  In `ifc-lite delivery`, unsupported characters or skipped records give every declared check on that model an `error` with the reason. This includes IDS and rule sets even when the structural check is off. The overall verdict is `fail` and the exit code is `1`.
  
  `@ifc-lite/encoding` exports `ambiguityOf`, `sourceAmbiguity`, the type `Ambiguity`, and the messages `AMBIGUITY_REASONS` and `OPEN_FILE_REASONS`.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` can now exit with `2` where it exited with `0` before. A CI job that expects `0` can start to fail without a change to its files, and always does for IFC2X3 files.
  
  - `1`: a confirmed error, that is a finding or a structural error. It now comes before open checks; such a file could give `2` before.
  - `2`: no confirmed error, but a check or rule gave no answer. The report says "not fully checked" and names each one: a rule with the result UNKNOWN, an IFC4 rule without a compiled program that applies to the file, and a check that no program makes or whose program or rule table is missing.
  - `0`: only a file without an error that was fully checked. No IFC2X3 file reaches this today, because `--verified` does not cover all of its `INVERSE`, `UNIQUE` and `WHERE` rules and attribute types. Use `--express` there if a job needs `0`.
  
  `report.valid` of `validateWithRattle` follows the same rule, and `report.notEvaluated` lists the open checks and rules. `--json` gains a top-level `status` (`valid`, `invalid`, `not-evaluated`) for `--verified`, which always matches the exit code. The text no longer says "Verified: valid". With `--fallback`, the first line says "(not verified)"; its exit codes stay those of `--express`.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` no longer calls a file valid when a rule is broken that the check programs do not check, such as 99 minutes in `IfcSite.RefLatitude` or a `FILE_NAME` author that is not a list. The ordinary TypeScript checker now checks those rules in the same run. It is not proved, so a rule that it finds broken, cannot decide or fails on is an open check: exit code `2` instead of `0`, never `1`. A confirmed error still gives `1`.
  
  The first line of a clean file now says `VALID (not everything proved)`, and a `Not proved` line says what the ordinary checker did. The JSON gains `verified.ordinary`. In `@ifc-lite/validate/rattle`, `validateWithRattle` lists these rules in `notEvaluated` with the owner `@ifc-lite/validate` and gains `report.ordinary`; `ordinaryChecks: false` turns this off.
  
  Large files take longer and need more memory. If the memory is not enough, this part stays open and the message says how to raise the limit.

### Patch Changes

- [#16011](https://github.com/LTplus-AG/ifc-lite/pull/16011) [`8027c5f`](https://github.com/LTplus-AG/ifc-lite/commit/8027c5f6264858987861475b96b150b4ace9963a) Thanks [@louistrue](https://github.com/louistrue)! - Report the check as not evaluated when a file holds a number that ISO 10303-21 does not allow, such as `5e-05`, `.5` or `1.e2`. The check programs accept these, so such a file could pass. The reason names the record, the bytes and what is wrong with the number.

- [#16011](https://github.com/LTplus-AG/ifc-lite/pull/16011) [`8027c5f`](https://github.com/LTplus-AG/ifc-lite/commit/8027c5f6264858987861475b96b150b4ace9963a) Thanks [@louistrue](https://github.com/louistrue)! - Report the check as not evaluated when `ifc-certify` refuses a file without naming the violation. Such a file no longer looks fully checked. A malformed STEP string that `ifc-certify` names is a confirmed finding: `validate --verified` exits with `1`, unless its only fault is a character written directly in UTF-8. Without `--verified` nothing changes.

- [#16158](https://github.com/LTplus-AG/ifc-lite/pull/16158) [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` no longer stops on a sign error whose EXPRESS rule it did not recognise, such as a negative `IfcColourRgb.Red`. It ended with exit code `2` and lost every other finding of the file. Rules with a range (`IfcNormalisedRatioMeasure`, `IfcDimensionCount`) and the derived scales of `IfcCartesianTransformationOperator` are now named, and the exit code is `1`. An error of the field ledger that has no name yet stays a confirmed error: rule `field-ledger`, with its record and attribute.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` ends at once when Docker or one of the check programs cannot be started. It printed its error before, but then kept running until the ten-minute time limit. A custom `DockerSpawnFn` no longer receives `timeout` and `killSignal`: the transport stops the program itself.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified --rattle-verify-sums` accepts the `SHA256SUMS` of rattle-ifc v0.2.0. It refused the file because of the model view tables in the `mvd/` folder of that release.

- [#16030](https://github.com/LTplus-AG/ifc-lite/pull/16030) [`d9e1960`](https://github.com/LTplus-AG/ifc-lite/commit/d9e1960277876b967d6b861d3ae3e7e1a08b5deb) Thanks [@louistrue](https://github.com/louistrue)! - Validation now reads a string in which the `\S\` directive is followed by an apostrophe, such as `'\S\''` for "§". Before, the string ended too early: a file that is correct by our reading of the standard, with such a string in its header, was refused because its schema looked missing, and records after such a string were skipped.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - When the check programs are missing, `validate --verified` names their public download and says that they need Linux on x86-64 with AVX2. The message and the guide no longer offer the npm package, which is not public.
- Updated dependencies [[`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/encoding@2.7.0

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
