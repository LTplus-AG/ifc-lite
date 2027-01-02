# @ifc-lite/bcf

## 6.3.0

### Minor Changes

- [#16213](https://github.com/LTplus-AG/ifc-lite/pull/16213) [`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160) Thanks [@louistrue](https://github.com/louistrue)! - Report unreadable IDS inputs and unverifiable bounds as not-evaluated instead of silently passing prohibiting rules:
  
  - `@ifc-lite/ids`: fail closed on unverifiable numeric or unparseable restriction bounds before applying `prohibited` inversion, preserve source STEP reference and unit-context evidence through applicability and requirement evaluation (including nested complex members and type-inherited sets), and expose optional `SpecificationResult.notEvaluated` and `IDSValidationSummary.notEvaluatedSpecifications` while keeping fail-closed `status: 'fail'` compatibility and definite-failure precedence.
  - `@ifc-lite/cli`: exit with code `2` from `ids` when no specification genuinely failed and at least one could not be evaluated, surface unreadable-input details, and report unknown IFC entity or standard property warnings.
  - `@ifc-lite/mcp`: include `notEvaluatedSpecifications` and IDS structure warnings in `ids_validate` results, and honor cancellation signals during validation.
  - `@ifc-lite/bcf`: emit dedicated "could not be checked" topics for incomplete IDS specifications while emitting failure topics only for proven violations when both occur.

### Patch Changes

- [#16199](https://github.com/LTplus-AG/ifc-lite/pull/16199) [`94a5907`](https://github.com/LTplus-AG/ifc-lite/commit/94a5907ee3348eecffb732b94d21baf8c9190959) Thanks [@louistrue](https://github.com/louistrue)! - Keep files in a BCF that the package doesn't read, such as attached documents, when it is opened with `readBCF`, edited and saved with `writeBCF`. This also works for shallow copies (`{ ...topic }`). A file is left out with a warning if it would exceed the limits for the number or unpacked size of files, can't be unpacked, has an unsafe or too long path, or could be mistaken for the image of a view that has none.

- [#16270](https://github.com/LTplus-AG/ifc-lite/pull/16270) [`a730f5c`](https://github.com/LTplus-AG/ifc-lite/commit/a730f5c909f7d04fee74762120486e73d1afe9f1) Thanks [@louistrue](https://github.com/louistrue)! - Opening a BCF file no longer loses a topic silently in two cases:
  
  - A damaged default `snapshot.png` or `snapshot.jpg` gives a warning, and its topic stays. Before, the whole topic was lost.
  - A topic folder directly in the archive that is named by a GUID and holds viewpoint files but no `markup.bcf` gives a warning that names the folder.

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.

## 6.2.4

### Patch Changes

- [#16012](https://github.com/LTplus-AG/ifc-lite/pull/16012) [`61d92e4`](https://github.com/LTplus-AG/ifc-lite/commit/61d92e4192870b22de658c17cccfa8f0df4faa88) Thanks [@louistrue](https://github.com/louistrue)! - Show the issue number of BCF topics in the viewer (prefixed with `#`, from the topic `index`, or a BCF API 3.0 server's own id) in the topic list, the topic details and publication entries, and search topics by number, title or description. A topic created on the server from the panel takes the number the server assigned at once. The BCF reader and the BCF API mapping drop an `index` that is not a 32-bit integer, which previously loaded and then blocked the export.
- Updated dependencies [[`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/encoding@2.7.0

## 6.2.3

### Patch Changes

- [#15870](https://github.com/LTplus-AG/ifc-lite/pull/15870) [`bc9125c`](https://github.com/LTplus-AG/ifc-lite/commit/bc9125cefcde552976d88dca51ba8fe281dacb43) Thanks [@louistrue](https://github.com/louistrue)! - Reduce repeated XML searches and replacements when reading and writing BCF archives with large component lists.

- [#15694](https://github.com/LTplus-AG/ifc-lite/pull/15694) [`3d08f7f`](https://github.com/LTplus-AG/ifc-lite/commit/3d08f7f3b390d331e30e8e74a827975491cbdf81) Thanks [@louistrue](https://github.com/louistrue)! - Drive BCF viewpoint import from markup `<Viewpoints>`/`<ViewPoint>` declarations with topic-scoped O(1) lookups, match unused `.bcfv` files by GUID before falling back to snapshot-only entries, isolate topic-level `snapshot.png` from unrelated viewpoints, and omit `.bcfv` on BCF 3.0 export for snapshot-only viewpoints so BCF 2.1 and 3.0 round-trip cleanly.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Decode XML references once and keep viewpoint snapshots linked.
- Updated dependencies [[`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/encoding@2.6.1

## 6.2.2

### Patch Changes

- [#15272](https://github.com/LTplus-AG/ifc-lite/pull/15272) [`a15b6cb`](https://github.com/LTplus-AG/ifc-lite/commit/a15b6cb4f1ada9a8650c9b21a0c6b12b7eb1ce62) Thanks [@louistrue](https://github.com/louistrue)! - `readBCF` opens archives with many topics faster (about a third to a half of the CPU time at 1,000 topics): it lists the viewpoint files of all topics in one pass instead of scanning the whole archive once per topic, and encodes snapshot previews in chunks. Results, warnings and limits are unchanged.

## 6.2.1

### Patch Changes

- [#13269](https://github.com/LTplus-AG/ifc-lite/pull/13269) [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f) Thanks [@louistrue](https://github.com/louistrue)! - Replace untyped `any` annotations with structural and ambient types across `server-client`, `export`, and `parser`, document an intentional catch swallow in `sdk`, and remove unused imports/locals across the touched packages.

- [#13557](https://github.com/LTplus-AG/ifc-lite/pull/13557) [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13413](https://github.com/LTplus-AG/ifc-lite/pull/13413) [`98e1e10`](https://github.com/LTplus-AG/ifc-lite/commit/98e1e10ca45a0322061d42e3981e0256ec117ccf) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `@ifc-lite/bcf` IDS-to-BCF topic grouping strategies and topic/viewpoint builders out of `ids-reporter.ts` with no public API change.

- [#13407](https://github.com/LTplus-AG/ifc-lite/pull/13407) [`2c98575`](https://github.com/LTplus-AG/ifc-lite/commit/2c98575596a44ddeae61825518084a8fa7f35132) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `@ifc-lite/bcf` archive limit enforcement, markup XML parsing, and viewpoint loading out of `reader.ts` and remove `as unknown as` casts with no public API change.

- [#13414](https://github.com/LTplus-AG/ifc-lite/pull/13414) [`d49bf4e`](https://github.com/LTplus-AG/ifc-lite/commit/d49bf4ec6d77503961e41e29af20f78edb0922d0) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `@ifc-lite/bcf` viewer coordinate and camera conversions out of `viewpoint.ts` and remove the internal import cycle with `section-plane-conversion.ts` with no public API change.

- [#13410](https://github.com/LTplus-AG/ifc-lite/pull/13410) [`ccc298a`](https://github.com/LTplus-AG/ifc-lite/commit/ccc298a212be9308c34ed8cb0ee5b3ed701f394d) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `@ifc-lite/bcf` markup XML serialization and component serialization out of `writer.ts` with no public API change.
- Updated dependencies [[`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1)]:
  - @ifc-lite/encoding@2.5.1

## 6.2.0

### Minor Changes

- [#12203](https://github.com/LTplus-AG/ifc-lite/pull/12203) [`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314) Thanks [@louistrue](https://github.com/louistrue)! - A blank user ('' or whitespace only) is no longer treated as a person. The library functions treat one as absent and never throw for it; the app boundaries (CLI flags, MCP tool inputs, viewer operations) refuse it with a clear error.
  
  - `@ifc-lite/mcp`: `MCPServer` drops a blank `AuthScope.user`, so the caller is anonymous. Remote BCF publication refuses it (`PERMISSION_DENIED`) instead of opening a journal for it, it no longer matches a blank reviewer entry (its reviews are unowned, like any caller without a user), and layer provenance records `mcp-agent` instead of the blank name. `request_review` refuses a blank reviewer, and the BCF tools refuse a blank `author` / `modified_by` (`INVALID_INPUT`).
  - `@ifc-lite/bcf`: `createBCFTopic`, `createBCFComment` and `updateTopicStatus` record the default author `ifc-lite` when given a blank one, and `createBCFFromIDSReport` uses its default author; none of them throw. New export `namesAuthor(author)` is that rule, for callers that want to refuse a blank author themselves. Reading an archive is unchanged: a BCF 2.1 file's own blank author is still kept as written.
  - `@ifc-lite/ifcx`: `createProvenanceManifest` records a blank `author.principal` as `unknown` instead of keeping the blank name (an empty one used to throw). Stored manifests are not rewritten.
  - `@ifc-lite/cli`: `bcf create` and `bcf add-comment` exit with a usage error on a blank `--author`, and `layer publish`, `merge`, `revert` and `rebase` on a blank `--principal`. `layer rebase` of a layer whose stored principal is blank authors the result as `--principal` (or the default principal) instead of keeping the blank name, and the default principal skips a blank `USER`/`USERNAME`.
  - `@ifc-lite/viewer`: the `bcf.author` operation and the MCP playground's BCF tools refuse a blank author, Flow publish treats a stored blank layer author as absent, a blank author saved earlier falls back to the default, and a layer review exported with a blank topic author is written as `anonymous`.
  - `@ifc-lite/collab`, `@ifc-lite/merge`: a published, merge or revert layer's header `author` now comes from its manifest, so a blank principal reads `unknown` in both.

## 6.1.0

### Minor Changes

- [`bba0340`](https://github.com/LTplus-AG/ifc-lite/commit/bba03408b8b8108dd3f339481d57f31bb431503e) Thanks [@louistrue](https://github.com/louistrue)! - BCF API 3.0 support. `discoverBcfService` now negotiates the version (3.0 preferred, 2.1 fallback) and returns it as `version`; pass it to `BcfApiClient`. New `negotiateBcfVersion`, and `resolveBcfService`, which resolves an address without credentials and keeps the version discovery negotiated; `resolveBcfServiceBaseUrl` is deprecated in its favour. On 3.0 the client reads `/auth` and `/current-user` from the Foundation API, `getExtensions` returns `users` and `user_id_type` on both versions, and topics map `server_assigned_id` to the new optional `BCFTopic.serverAssignedId`. New `findFoundationApiBaseUrl` and `foundationApiBaseUrlFrom` in `@ifc-lite/opencde-foundation` read the Foundation API base from `/foundation/versions`.

### Patch Changes

- [#12139](https://github.com/LTplus-AG/ifc-lite/pull/12139) [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75) Thanks [@louistrue](https://github.com/louistrue)! - A BCF viewpoint number that is not exactly a decimal (`1,5`, `12abc`, `0x10`)
  is now treated as unusable, so the camera is dropped as for any other broken
  coordinate, instead of being read as its leading digits and placed elsewhere.
- Updated dependencies [[`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75)]:
  - @ifc-lite/encoding@2.5.0

## 6.0.0

### Major Changes

- [#11483](https://github.com/LTplus-AG/ifc-lite/pull/11483) [`6e8b8a0`](https://github.com/LTplus-AG/ifc-lite/commit/6e8b8a0bc0213c76bbc0641862a80413f641039e) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Write BCF 3.0 `Guid` attributes (Topic, Comment, Viewpoint, RelatedTopic, DocumentReference, viewpoint file) and `<DocumentGuid>` in lowercase hex. BCF 3.0 `shared-types.xsd` accepts only lowercase, so a project read from a 2.1 archive with uppercase GUIDs wrote a 3.0 archive that failed schema validation. The 3.0 writer now throws when two topic guids, or two comment, viewpoint or document-reference guids within one topic, differ only by case, since lowercasing would merge them. BCF 2.1 output is unchanged.

### Patch Changes

- [#11552](https://github.com/LTplus-AG/ifc-lite/pull/11552) [`f9ad478`](https://github.com/LTplus-AG/ifc-lite/commit/f9ad4788b243aec5025e77288592692026261d5c) Thanks [@louistrue](https://github.com/louistrue)! - BCF 3.0 writer no longer emits an empty `<Comment>` text or empty `<Label>`, which the official markup.xsd rejects (both are non-empty strings but optional elements). A viewpoint-only comment is written without a text element and keeps its viewpoint reference; blank labels are dropped. BCF 2.1 output is unchanged.

## 5.2.3

### Patch Changes

- [#11487](https://github.com/LTplus-AG/ifc-lite/pull/11487) [`f048b75`](https://github.com/LTplus-AG/ifc-lite/commit/f048b753065778f6f6e304d0efcb945005e1bd57) Thanks [@petruconduraru](https://github.com/petruconduraru)! - The BCF reader no longer drops topics from archives whose XML is not UTF-8. It decodes every entry by byte-order mark and first-byte shape (UTF-16 with or without a BOM), so a UTF-16 `markup.bcf` keeps its topic and a UTF-16 `bcf.version` no longer rejects the archive, and it reads an ISO-8859-1 or windows-1252 entry that declares that encoding instead of replacing accented characters with U+FFFD. A `utf-16` declaration over UTF-8 bytes is still read as UTF-8.

## 5.2.2

### Patch Changes

- [#11115](https://github.com/LTplus-AG/ifc-lite/pull/11115) [`cf65b36`](https://github.com/LTplus-AG/ifc-lite/commit/cf65b3686136786a72b3bfabf0f1222ab211e675) Thanks [@louistrue](https://github.com/louistrue)! - Distinguish malformed BCF archive errors from resource-limit errors so callers can classify import refusals.

- [#11222](https://github.com/LTplus-AG/ifc-lite/pull/11222) [`327a733`](https://github.com/LTplus-AG/ifc-lite/commit/327a733e8acd386c5b2252cc605117175f9c8c20) Thanks [@louistrue](https://github.com/louistrue)! - Classify missing or ambiguous BCF archive version files as malformed archive errors.

## 5.2.1

### Patch Changes

- [#8166](https://github.com/LTplus-AG/ifc-lite/pull/8166) [`f0d5de0`](https://github.com/LTplus-AG/ifc-lite/commit/f0d5de0aabe911dc42461cc43e48c42065ea4a02) Thanks [@louistrue](https://github.com/louistrue)! - A BCF export no longer writes characters XML 1.0 forbids (a vertical tab pasted from a word processor, a backspace). They made markup.bcf not well-formed and other BCF tools refused the whole file; they are now dropped (with unpaired surrogates) when the text is escaped.

## 5.2.0

### Minor Changes

- [#8164](https://github.com/LTplus-AG/ifc-lite/pull/8164) [`f2496f8`](https://github.com/LTplus-AG/ifc-lite/commit/f2496f876cfc02c1f79e265e3d7b6475722cdc7e) Thanks [@louistrue](https://github.com/louistrue)! - `createBCFFromIDSReport` now gives every viewpoint without a snapshot a small placeholder PNG in `snapshotData`. BIMcollab Zoom on Windows treats a viewpoint without a `<Snapshot>` as missing ("This issue has no viewpoint to zoom to") even when its camera and components are valid. The [#7974](https://github.com/LTplus-AG/ifc-lite/issues/7974) reporter saw the same in Revit, Navisworks and Dalux. Snapshots passed through `entitySnapshots` are unchanged. Written archives and BCF-API uploads of these projects therefore include the placeholder image. New exports: `fillMissingSnapshots(project)` applies the same fallback to any project, `placeholderSnapshotPng()` returns its bytes, and `isPlaceholderSnapshot(viewpoint)` detects it, including after a round trip, so previews and reports can skip it.

### Patch Changes

- [#8179](https://github.com/LTplus-AG/ifc-lite/pull/8179) [`78cb437`](https://github.com/LTplus-AG/ifc-lite/commit/78cb4378af79b998ed1ac4c373dcf2f7adf9254b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `clippingPlaneToSectionPlane` no longer clamps the section position to 0-100. A clipping-plane location outside the given bounds is a legal BCF cut, and it now comes back as a position below 0 or above 100, so a viewpoint's cut stays where it was written instead of moving onto the nearest bound face. A non-finite location gives the midpoint, 50, as a zero-extent axis already did. Callers that need a 0-100 value must clamp it themselves. The `ViewerSectionPlane.position` and renderer `SectionPlane.position` comments now say that values outside 0-100 are cuts beyond the bounds; the renderer already resolved them linearly.

## 5.1.0

### Minor Changes

- [#7586](https://github.com/LTplus-AG/ifc-lite/pull/7586) [`b0266d9`](https://github.com/LTplus-AG/ifc-lite/commit/b0266d9317d3b839082d2f5440fd7dd83a3f9fe0) Thanks [@louistrue](https://github.com/louistrue)! - Several cutting planes through BCF and the SDK ([#7545](https://github.com/LTplus-AG/ifc-lite/issues/7545)). `createViewpoint({ sectionPlanes })` writes one `ClippingPlanes` entry per enabled plane and `extractViewpointState` returns them all as `sectionPlanes` (the first still as `sectionPlane`). `bim.viewer` gains `getSections()`, `setSections()`, `addSection()` and `removeSection(id)`; a backend that clips with a single plane keeps working (the new methods are optional on `ViewerBackendMethods` and fall back to `getSection` / `setSection`). `bim.bcf.createViewpoint` and `extractViewpointState` take and return `sectionPlanes` too.

### Patch Changes

- [#7993](https://github.com/LTplus-AG/ifc-lite/pull/7993) [`2567025`](https://github.com/LTplus-AG/ifc-lite/commit/256702564c78b193bae2474de4adbe6e4db83775) Thanks [@louistrue](https://github.com/louistrue)! - Preserve BCF 3.0 coloring components and all color groups when reading nested Components containers.
- Updated dependencies [[`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7)]:
  - @ifc-lite/encoding@2.4.0

## 5.0.1

### Patch Changes

- [#7488](https://github.com/LTplus-AG/ifc-lite/pull/7488) [`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update the n3 runtime dependency in @ifc-lite/semantic and the optional @tauri-apps/api dependency in @ifc-lite/geometry. Refresh happy-dom development dependencies in @ifc-lite/bcf, @ifc-lite/embed-sdk and @ifc-lite/ids, and the @anthropic-ai/sdk development dependency in @ifc-lite/ids-agent.

## 5.0.0

### Major Changes

- [#5970](https://github.com/LTplus-AG/ifc-lite/pull/5970) [`f64353f`](https://github.com/LTplus-AG/ifc-lite/commit/f64353f10fb643a664a9f3f485ef009b1d2622f8) Thanks [@louistrue](https://github.com/louistrue)! - Removed `BCFOverlayRenderer` and `BCFOverlayRendererOptions` ([#5511](https://github.com/LTplus-AG/ifc-lite/issues/5511), charter [#5478](https://github.com/LTplus-AG/ifc-lite/issues/5478)). The framework-agnostic DOM overlay class — and the injected `<style>` stylesheet it carried — is gone; the viewer's `BCFOverlay` was its only consumer and now renders markers, connector lines and hover tooltips as `Pin` / `AnchoredCard` primitives on the viewport's shared scene-overlay projector instead of running its own `requestAnimationFrame` polling loop against this class. `computeMarkerPositions` and every other export of `@ifc-lite/bcf` are unchanged — marker *position* computation stays a pure, viewer-agnostic function; only the DOM rendering class is removed. A consumer still wanting a plain-DOM BCF overlay (no React) needs to render markers itself from `computeMarkerPositions`' output.

## 4.2.1

### Patch Changes

- [#5804](https://github.com/LTplus-AG/ifc-lite/pull/5804) [`7fae2b8`](https://github.com/LTplus-AG/ifc-lite/commit/7fae2b8b2d6264a90af3235d95e0a4f6c257b9d7) Thanks [@louistrue](https://github.com/louistrue)! - `BCFOverlayRenderer` now takes its colours from the host page's CSS custom properties instead of a hard-coded dark palette, so the marker tooltip is legible on light pages as well as dark ones ([#5491](https://github.com/LTplus-AG/ifc-lite/issues/5491)). The tooltip reads `--color-popover`, `--color-popover-foreground`, `--color-muted-foreground` and `--color-border`; pins read `--overlay-status-danger` / `-warn` / `-ok` (open / in progress / resolved), `--overlay-ink-muted` (closed), `--overlay-ink` (any other status) and `--overlay-halo` (outline and index); the active marker is ringed in `--overlay-accent`. Every property has a light fallback, so a page that defines none of them still gets a readable dark-on-white tooltip.

- [#5906](https://github.com/LTplus-AG/ifc-lite/pull/5906) [`e6ebbef`](https://github.com/LTplus-AG/ifc-lite/commit/e6ebbefde52670adbdb0c35bc19baed0453ca42f) Thanks [@louistrue](https://github.com/louistrue)! - Write ZIP archives with "version needed to extract" 2.0 on DEFLATE entries, as the ZIP APPNOTE requires. JSZip hardcodes 1.0 on every entry, so `writeBCF` (.bcfzip) and `ParquetExporter.exportBOS` (.bos) now pack with fflate, which writes 2.0 itself. Found while investigating [#3612](https://github.com/LTplus-AG/ifc-lite/issues/3612); this is not shown to be the cause of the Solibri import failure reported there.

## 4.2.0

### Minor Changes

- [#5247](https://github.com/LTplus-AG/ifc-lite/pull/5247) [`becc9dc`](https://github.com/LTplus-AG/ifc-lite/commit/becc9dc4bd33267dbe8522f788fb8936dd349b70) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `readBCF` silently dropping topics nested below the archive root (e.g. `MyProject/<guid>/markup.bcf`, the shape produced by zipping a folder rather than its contents) and dropping viewpoints named with an uppercase `.BCFV` extension. Both previously vanished with no warning and no error. Topic-folder matching now works at any depth while explicitly excluding `__MACOSX` resource-fork shadow paths, so this is a behaviour change consumers may observe as more topics/viewpoints being read from archives that used to import as empty or incomplete.

### Patch Changes

- [#5293](https://github.com/LTplus-AG/ifc-lite/pull/5293) [`77f5e16`](https://github.com/LTplus-AG/ifc-lite/commit/77f5e16e939aac5d28301c56a29c04472aa90792) Thanks [@louistrue](https://github.com/louistrue)! - Fix `readBCF` silently returning an empty project for a `.bcfzip` whose entries use backslash path separators (a real historical Windows-zip-writer output). Entry names are normalised to `/` once when the archive loads, so the archive root, topic folders, viewpoints and snapshots all resolve, including in a zipped-folder archive. A `markup.bcf` that no topic folder can claim is now reported through `onWarning` (and the console) instead of reading as a successful empty result.

- [#5278](https://github.com/LTplus-AG/ifc-lite/pull/5278) [`610c3a1`](https://github.com/LTplus-AG/ifc-lite/commit/610c3a1d60c76850c2d2cc839e176f97ec0e2ca6) Thanks [@louistrue](https://github.com/louistrue)! - `readBCF` now reads `bcf.version` and `project.bcfp` when their names differ only in case (for example `MyProject/BCF.VERSION`), at the archive root and inside a wrapped project folder. Previously the wrapped root was matched case-insensitively and then read under a lowercase name that did not exist, so the import failed with `missing bcf.version`.

## 4.1.0

### Minor Changes

- [#4872](https://github.com/LTplus-AG/ifc-lite/pull/4872) [`1cc533f`](https://github.com/LTplus-AG/ifc-lite/commit/1cc533f5ca326a8d574ca5e870dfdafec7df32d0) Thanks [@louistrue](https://github.com/louistrue)! - BCF viewpoints are now written and read in IFC world coordinates ([#4806](https://github.com/LTplus-AG/ifc-lite/issues/4806)). The viewer captured the camera, section plane and clash/IDS framing cameras in its origin-shifted render frame, so for a georeferenced model BIMcollab, usBIM and other BCF tools put the camera kilometres from the building, and imported cameras landed off-model the same way. `@ifc-lite/bcf` adds `translateViewpoint`, and `createBCFFromClashResult` accepts a `worldOffset`. Viewpoints written by earlier ifc-lite versions still open in place. Topics and viewpoints captured from the BCF panel while a clash is focused now carry the clashing pair as found objects and colouring, and the Clash panel's topic records its source-file header.

- [#4880](https://github.com/LTplus-AG/ifc-lite/pull/4880) [`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744) Thanks [@louistrue](https://github.com/louistrue)! - BCF viewpoints are written in IFC world coordinates outside the viewer too ([#4879](https://github.com/LTplus-AG/ifc-lite/issues/4879)). `ifc-lite clash --bcf`, the MCP playground's `clash_bcf_export` and `bim.bcf.createViewpoint({ camera: bim.viewer.getCamera() })` wrote render-frame (origin-shifted, RTC-local) cameras, so other BCF tools put the camera hundreds of kilometres from a georeferenced building. A new `@ifc-lite/geometry/world-frame` entry point holds the one render frame <-> world conversion (`renderFrameWorldOffset`, `totalYupOffset`, `ifcToViewerAxes`, `viewerToIfcAxes`, `federationFrameInfo`), which the viewer, CLI, playground and SDK all use. `@ifc-lite/bcf` adds `viewpointFromWorld`, the inverse of `translateViewpoint` that keeps viewpoints written by ifc-lite before [#4806](https://github.com/LTplus-AG/ifc-lite/issues/4806) in place. In the SDK, `ViewerBackendMethods` gains an optional `getRenderFrameOffset()`; when a backend provides it (the viewer does), `bim.bcf.createViewpoint()` adds it and `bim.bcf.extractViewpointState()` subtracts it, so viewpoints are world coordinates and extracted cameras are ready for `bim.viewer.setCamera()`. Backends without it, and `new BCFNamespace()` with no backend, behave as before.

## 4.0.0

### Major Changes

- [#4509](https://github.com/LTplus-AG/ifc-lite/pull/4509) [`9a271dc`](https://github.com/LTplus-AG/ifc-lite/commit/9a271dcb19dff2f9bca72fc3505ce5a71b3e800b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `createViewpoint`/`extractViewpointState` reading an active-but-empty isolation (the viewer isolated to a set that currently matches nothing — an empty viewport) the same as no isolation at all.
  
  - `createViewpoint({ visibleGuids: [] })` (isolation active, zero entities) previously wrote no `components.visibility` at all, so the resulting BCF viewpoint claimed the whole model was visible. It now correctly writes `defaultVisibility: false` with no exceptions. This was reachable via `@ifc-lite/sdk`'s `bim.bcf.createViewpoint()`, which already produced `visibleGuids: []` for `{ defaultVisibility: false, exceptions: [] }` input — a real caller shape, not a hypothetical.
  - `extractViewpointState()`'s `visibleGuids` field is now `string[] | null` (was `string[]`): `null` means the read viewpoint carried no isolation channel, while a non-null array — empty included — means isolation was active in the captured viewpoint, down to "matched nothing". A BCF viewpoint from any conformant tool with `<Visibility DefaultVisibility="false"/>` and no `<Exceptions>` is spec-valid and previously round-tripped back as "no isolation" instead of "isolated to nothing". `@ifc-lite/sdk`'s `ExtractedViewpointState.visibleGuids` carries the same type change.
  
  - `bim.bcf.createViewpoint()`'s `components.visibility.defaultVisibility` is now **optional**, and an absent value is read as `true`, per BCF's schema default ("everything is visible, the exceptions are HIDDEN"). It was previously truthy-tested, which mapped an absent value onto the isolation arm — inverting the spec's default, and, with no exceptions to isolate, turning a caller who said nothing about visibility into a viewpoint asserting a blank viewport. Pass `defaultVisibility: false` explicitly to isolate.
  
  `hiddenGuids` is unaffected: it is a blocklist, where an absent and an empty set both correctly mean "hide nothing" (matching `packages/renderer/src/entity-visibility.ts`'s `isEntityVisible` convention), so it keeps its `.length > 0` check.
  
  When both `visibleGuids` and `hiddenGuids` are supplied, the isolation allowlist wins and the blocklist is not written. That is deliberate and lossless rather than a dropped input: BCF's `<Visibility>` carries a single `DefaultVisibility` flag, so only one of the two modes is expressible at all, and an allowlist already hides everything outside itself.

## 3.0.1

### Patch Changes

- [#3970](https://github.com/LTplus-AG/ifc-lite/pull/3970) [`8eb1c25`](https://github.com/LTplus-AG/ifc-lite/commit/8eb1c258fafc73bd9c83c7af95ba2feebf00fb34) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix three cases in `@ifc-lite/bcf` where a failure or absence produced a result indistinguishable from success:
  
  - Reading a `.bcfzip` where two topic folders declare the same `Topic/@Guid` no longer silently overwrites one topic in the resulting map; the first one read is kept and a `console.warn` reports the collision.
  - Reading a `Topic/Index` value that is not a valid number now yields `undefined`, matching the treatment of every other numeric field in the reader, instead of a `NaN` stored as a plain `number`.
  - Writing a viewpoint's snapshot now resolves the snapshot bytes once, before deciding whether to emit the markup `<Snapshot>` reference, so a `data:` URL that fails to decode can no longer produce an archive whose markup references a snapshot file that was never written.
  
  Also split `reader.ts`'s BCFV viewpoint-content parsing (camera shapes, point/direction, lines, clipping planes, bitmaps) into `reader-viewpoint-content.ts`, and `writer.ts`'s markup-element writers (header/file, BIM snippet, document reference, line, clipping plane, bitmap) into `writer-markup-elements.ts`, to bring both files back under the repo's module-size budget. Pure internal refactor: no behaviour change, and `@ifc-lite/bcf`'s public API is unchanged.

- [#4029](https://github.com/LTplus-AG/ifc-lite/pull/4029) [`49edb1e`](https://github.com/LTplus-AG/ifc-lite/commit/49edb1e62451fe48f799652b2ef95d0c980298d1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Extend `schema-validation.test.ts` to validate two genuine third-party BCF archives already in the repo (`test-data/PerspectiveCamera.bcf`, `test-data/OrthogonalCamera.bcf`) against the vendored buildingSMART v2.1 XSDs, closing a gap where every schema-validation test checked only fixtures this codebase built by hand from its own understanding of the schema. Test-only, no source change.

- [#4039](https://github.com/LTplus-AG/ifc-lite/pull/4039) [`ad193bd`](https://github.com/LTplus-AG/ifc-lite/commit/ad193bd23fc97b2e7167d740c447ca87680c7c07) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add a second, independently-produced third-party BCF archive (`test-data/AC20-FZK-Haus_BIMcollabZoom.bcf`, produced by BIMcollab Zoom) alongside the existing buildingSMART/iabi.BCF pair, and validate its `bcf.version`/`project.bcfp`/`markup.bcf`/`.bcfv` entries against the vendored BCF 2.1 XSDs. It also exercises shapes neither our writer nor either existing fixture produces: a `<Comment>` element, a zero-length directory entry, `TopicStatus="Active"`, and generic `viewpoint.bcfv`/`snapshot.png` filenames instead of our own `Viewpoint_<guid>`/`Snapshot_<guid>` convention. New reader assertions pin that the viewpoint declared by its top-level `<Viewpoints Guid="...">` entry is recovered and that `comment.viewpointGuid` (copied from the Comment's own nested `<Viewpoint Guid="..."/>`) resolves to it. A second fixture, `AC20-FZK-Haus_BIMcollabZoom-CommentOnly.bcf`, is the same archive with only that top-level `<Viewpoints>` element removed (schema-valid, since markup.xsd declares it `minOccurs="0"`); it pins that the reader's topic-folder `.bcfv` glob still recovers the viewpoint when markup.bcf makes no top-level declaration at all -- not through any comment-driven lookup, since none exists. No source change.

- [#4097](https://github.com/LTplus-AG/ifc-lite/pull/4097) [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Finish renaming the BCF "issues" language to "topics" across the app, docs, and package-facing text. Per the BCF-XML specification, `Topic` is the container element and `Issue` is only one `TopicType` value among several (Request, Comment, Error, Warning, Info); the previous patch fixed the BCF panel's own title, heading, empty-state copy, and topic-title placeholder, and left the rest of the product inconsistent.
  
  Remaining app-visible surfaces now fixed: the Analyze ribbon's "BCF issues" toggle button (a fourth site, alongside the command palette, main toolbar, and workspace-panel controls fixed previously), the compare panel's "Create BCF issue" affordance and "Issue for" header, the auto-created BCF project's default name (`<model>_Issues` → `<model>_Topics`, matching the BCF panel's own default), the landing-page hero animation's "Issue" step label, the MCP playground's BCF category blurb and example export path, and BCF-related copy across three in-app tours (`bcf`, `compare`, `clash`) — tour titles/descriptions plus five step titles/bodies.
  
  Docs updated to match: `docs/index.md`, `README.md`, `docs/guide/quickstart.md`, `docs/guide/bcf.md`, `docs/api/typescript.md`, and the CLI guide/reference's `bcf` examples (`--out topic.bcf`, `bcf list topics.bcf`), which also renamed the example filenames for consistency — they are illustrative only; the CLI has no default BCF filename.
  
  Also reworded now-inconsistent internal comments and JSDoc in the touched files, `@ifc-lite/bcf`'s package README and `createTopic` doc comment, `@ifc-lite/bcf-api`'s README, `@ifc-lite/sdk`'s `bim.bcf` namespace docs, `@ifc-lite/mcp`'s `bcf` tool docblock and fire-rating prompt template, and `@ifc-lite/sandbox`'s clash-to-BCF tool description — all comment/doc-only, no behavior change beyond the CLI's `bcf create` usage-message example (`--title "Issue"` → `--title "Missing door"`, matching the `--help` listing).
  
  Left deliberately unchanged: `bcfHelpers.tsx`'s `TOPIC_TYPES` list and every other real `TopicType` spec value (including the MCP `bcf` tool's `type` default and the sandbox playground's `topicType` default, both `'Issue'`), `ClashPanel`'s unrelated clash-detection "issues", GitHub issue-number references, and `registry.ts`'s `id: 'bcf'` panel key.

- [#4151](https://github.com/LTplus-AG/ifc-lite/pull/4151) [`c6e4713`](https://github.com/LTplus-AG/ifc-lite/commit/c6e471329c1685e52277a8927da06c452756a4fd) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Name a topic's first (or only) viewpoint `viewpoint.bcfv`/`snapshot.<ext>` instead of a GUID-prefixed `Viewpoint_<guid>.bcfv`/`Snapshot_<guid>.<ext>`; additional viewpoints in the same topic keep a GUID-qualified name, now as a suffix (`<guid>_viewpoint.bcfv`) rather than a prefix, matching the convention BIMcollab uses. Investigation on [#3612](https://github.com/LTplus-AG/ifc-lite/issues/3612) (a BCF export rejected by Solibri while the same topic re-exported by BIMcollab was accepted) narrowed the difference between the two archives to this filename convention -- both forms are schema-legal, since `markup.bcf` names the file explicitly, but a reader that assumes the conventional name rather than following the reference fails on the old prefix form. The markup `<Viewpoint>`/`<Snapshot>` reference and the archive entry are computed from one shared name so the two can never disagree.

## 3.0.0

### Major Changes

- [#3574](https://github.com/LTplus-AG/ifc-lite/pull/3574) [`1d51937`](https://github.com/LTplus-AG/ifc-lite/commit/1d519376392e405645166761cc537bfbed9083cf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop the BCF reader from fabricating a `CreationAuthor`/`Author` when a `markup.bcf` omits the required element, and stop the writer from emitting an archive that omission makes schema-invalid.
  
  `markup.xsd` declares `Topic/CreationAuthor` and `Comment/Author` as required `UserIdType` (string) elements with no schema default — the same shape as `Topic/CreationDate`/`Comment/Date`, which a prior release already stopped fabricating. When a non-conformant source file omitted one, the reader substituted the literal string `'Unknown'`, which is indistinguishable downstream from a genuinely-declared author name.
  
  Two breaking changes, both on the read/write round trip for such a file:
  
  - `BCFTopic.creationAuthor` and `BCFComment.author` are now `string | undefined`. The reader passes through what the file declared and substitutes nothing. Code that assumed a `string` — `topic.creationAuthor.split('@')[0]`, string-templating `comment.author` — has to handle the missing case.
  - `writeBCF` now rejects a topic or comment with no author (and a topic with `ModifiedDate` but no `ModifiedAuthor`/`CreationAuthor` to fall back to) instead of silently emitting an author-less element, whose absence makes the `markup.bcf` fail `markup.xsd` in both BCF 2.1 and 3.0. This is the same rule the writer already applies to `CreationDate`/`Date` and to a BCF 3.0 topic with no `TopicType`: it will neither invent a value the source never stated nor hand back an archive it knows is invalid. The error names the element and the topic/comment guid, so a caller that does know the author can supply it and write again.

- [#3530](https://github.com/LTplus-AG/ifc-lite/pull/3530) [`18e4de8`](https://github.com/LTplus-AG/ifc-lite/commit/18e4de865884d3126f478a9081cf56178fefcd00) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop the BCF reader from fabricating a `CreationDate`/`Date` when a `markup.bcf` omits the required element, and stop the writer from emitting an archive that omission makes schema-invalid.
  
  `markup.xsd` declares `Topic/CreationDate` and `Comment/Date` as required `xs:dateTime` elements with no schema default. When a non-conformant source file omitted one, the reader substituted `new Date().toISOString()` — the wall-clock time *at read time*. That value is indistinguishable downstream from a genuinely-declared timestamp (it drives topic/comment chronological sort and the "Created on" label), and it isn't even stable across repeated reads of the same untouched archive: reading the file twice produced two different "creation" dates.
  
  Two breaking changes, both on the read/write round trip for such a file:
  
  - `BCFTopic.creationDate` and `BCFComment.date` are now `string | undefined`. The reader passes through what the file declared and substitutes nothing. Code that assumed a `string` — `formatDate(topic.creationDate)`, `new Date(comment.date)` — has to handle the missing case.
  - `writeBCF` now rejects a topic or comment with no date instead of silently dropping the element, whose absence makes the `markup.bcf` fail `markup.xsd` in both BCF 2.1 and 3.0. This is the same rule the writer already applies to a BCF 3.0 topic with no `TopicType`: it will neither invent a value the source never stated nor hand back an archive it knows is invalid. The error names the element and the topic/comment guid, so a caller that does know the date can supply it and write again.

### Patch Changes

- [#3856](https://github.com/LTplus-AG/ifc-lite/pull/3856) [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb) Thanks [@louistrue](https://github.com/louistrue)! - Let a caller supply the viewport aspect ratio a BCF 3.0 camera requires.
  
  `v3_0/visinfo.xsd` makes `<AspectRatio>` a required child of both camera types
  and the writer refuses to invent one, but `ViewerCameraState` had no field for
  it. Every viewpoint `createViewpoint` produced was therefore unwritable as BCF
  3.0, and `writeBCF` throws for the whole archive on the first such camera, so a
  single captured viewpoint meant no export at all. `ViewerCameraState` now
  carries an optional `aspectRatio` that `cameraToPerspective`/`cameraToOrthogonal`
  pass through and `perspectiveToCamera`/`orthogonalToCamera` return. A caller
  that supplies nothing still gets no `AspectRatio`, as BCF 2.1 requires.
  
  `@ifc-lite/renderer` gains `Camera.getAspect()`, which reports the ratio the
  projection is built from. That is the drawing buffer's ratio, not the CSS box's
  (the render loop floors canvas width to a multiple of 64 for WebGPU texture row
  alignment), and it is the one BCF wants: a viewpoint's snapshot PNG comes from
  the same buffer, so the written ratio describes the image actually in the
  archive.

- [#3856](https://github.com/LTplus-AG/ifc-lite/pull/3856) [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb) Thanks [@louistrue](https://github.com/louistrue)! - Write the `DocumentReference/@Guid` that BCF 3.0 requires.
  
  2.1's markup.xsd leaves the attribute optional and 3.0's
  `DocumentReferenceAttributes` marks it `use="required"`, so a 3.0 topic
  carrying a document reference without one produced a `markup.bcf` that fails
  validation, and a viewer that rejects markup.bcf drops the topic entirely. A
  guid is now derived when the caller supplied none, and written back onto the
  reference so the in-memory project matches the file. A caller-supplied guid is
  kept, and BCF 2.1 output is unchanged.
  
  The guid is a pure function of the topic, the document and the position, so two
  exports of one unchanged project are byte-identical. `uuidFromSeed` moved from
  `@ifc-lite/clash` to `@ifc-lite/encoding` to make that sharing possible without
  a package cycle (`@ifc-lite/clash` depends on `@ifc-lite/bcf`); it is now
  exported from `@ifc-lite/encoding`, and `@ifc-lite/clash` re-exports it from its
  existing path, so no clash caller changes.

- [#3893](https://github.com/LTplus-AG/ifc-lite/pull/3893) [`3284390`](https://github.com/LTplus-AG/ifc-lite/commit/328439014322dafaecb1bc930cd66ce5192c3c74) Thanks [@louistrue](https://github.com/louistrue)! - Frame IDS report cameras from the box corners, not the largest side
  
  `computeCameraFromBounds` derived its standoff from the longest side of the
  entity bounds times a fixed factor. A side length is not what the projection
  sees: down the southeast-isometric axis the camera uses, a box projects wider
  than any of its sides, so the worst corner of a unit cube sat outside the
  frustum at 16/9 (vertical slope 0.837 against the tan(30 deg) = 0.577 limit)
  and outside it horizontally at 9/16 (0.344 against 0.325).
  
  The distance is now the smallest standoff that puts all eight corners inside
  both half-angles for the given field of view and aspect ratio, with the same
  1.5x padding on top. The view direction and up vector are unchanged. Cameras
  for boxes that were already cropped move further out; a landscape export of a
  cube frames exactly as a square one does.

- [#3669](https://github.com/LTplus-AG/ifc-lite/pull/3669) [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `readBCF` silently dropped every `Topic` label from a BCF 3.0 archive. BCF 2.1's markup.xsd repeats the label element itself (`<Labels>Structural</Labels><Labels>Urgent</Labels>`), while 3.0 wraps one `<Labels>` container around repeated `<Label>` children (`<Labels><Label>Structural</Label><Label>Urgent</Label></Labels>`). The reader's label regex only matched the 2.1 shape's direct text content, so a conformant 3.0 archive's `<Labels>` — immediately followed by a nested `<Label>` tag rather than text — matched nothing and the topic came back with no labels at all, with no warning. The reader now recognizes both shapes.
  
  A CDATA-wrapped label (`<Label><![CDATA[Urgent & Important]]></Label>`) was dropped by the same regex, in both shapes, for the same reason: a CDATA section's content starts with `<`. Label text is now read CDATA-tolerantly — CDATA content stays literal per the XML spec, surrounding text is still entity-decoded, and real child markup still reads as not-a-text-value.

- [#3669](https://github.com/LTplus-AG/ifc-lite/pull/3669) [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Three more `readBCF` import-side gaps, filed as follow-ups to the label/CDATA and `DefaultVisibility` reader fixes shipping in this same release (each has its own entry):
  
  - A CDATA-wrapped `<Title>` or `<Comment>` fell back to `'Untitled'` / `''` instead of being read: `extractElement`'s content regex rejected CDATA the same way `parseLabels`'s did before it was fixed, but only `parseLabels` had been given the CDATA-aware extractor. `extractElement` (and every field that goes through it — Title, Comment, and the rest) now shares the same CDATA-tolerant decoding.
  - `<DocumentReference isExternal="1">` read back as `isExternal: false`. markup.xsd types `isExternal` as `xs:boolean`, whose lexical space is `{true, false, 1, 0}`; the reader's other two `isExternal` sites already accepted the numeral form, this one compared only against the literal `'true'`.
  - A whitespace-only `DefaultVisibility` (e.g. `DefaultVisibility="   "`) read as `true` instead of falling back to the archive version's schema-declared default. Trimming produces the empty string, which is not a member of `xs:boolean`'s lexical space — the same as the attribute being absent — but the reader treated an empty trimmed value as an explicit, truthy one.
  
  Also unifies the four hand-rolled `xs:boolean` parses this package had (`DefaultVisibility`, `ViewSetupHints`'s per-attribute flags, and the header `<File>` and `<BimSnippet>` `isExternal` reads) behind one shared `parseXsBoolean(raw, { ifUnrecognized })`, each call site keeping its own absent-case default. As part of that, a whitespace-only `<File isExternal="   ">` and `<ViewSetupHints SpacesVisible="   ">` now read the same as an absent attribute (`isExternal`/`spacesVisible`: `undefined`) instead of `false` — consistent with the whitespace-only `DefaultVisibility` fix in the third bullet above, and with the same reasoning: a blank value is not a member of `xs:boolean`'s lexical space, so it should not be read as an explicit `false`. In the other direction, `xs:boolean` carries `whiteSpace=collapse`, so a padded but otherwise valid `" true "` / `" 1 "` is lexically valid; every one of these sites previously compared the untrimmed value against the literal `'true'`/`'1'` and read a padded value as `false`. All five now trim before comparing.

- [#3669](https://github.com/LTplus-AG/ifc-lite/pull/3669) [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Two `readBCF` defects in the same `DefaultVisibility` read, both of which inverted a third-party BCF 3.0 viewpoint's visibility on import. (This release also carries separate `@ifc-lite/bcf` reader fixes for dropped BCF 3.0 topic labels and for CDATA/`xs:boolean` handling; each has its own entry.)
  
  - An omitted `<Visibility>`/`DefaultVisibility` attribute was treated as `true` for every BCF archive, but visinfo.xsd only leaves that undefined for 2.1 — 3.0 declares `default="false"`. A spec-legal 3.0 viewpoint that omits the attribute (meaning "show only the listed exceptions") was silently read as "show everything." The reader now resolves the omitted-attribute default per the archive's own `bcf.version`; a 2.1 archive with the same omission is unaffected.
  - An explicit `DefaultVisibility="0"` read back as `true`. `xs:boolean`'s lexical space is `{true, false, 1, 0}`, but the reader compared only against the literal `'false'`, so the numeral form of false read as its opposite — for 2.1 and 3.0 alike.
  
  ifc-lite's own writer always emits the attribute explicitly, and always in the `true`/`false` form, so neither could surface from a self-round-trip — only from a third-party BCF file.

- [#3667](https://github.com/LTplus-AG/ifc-lite/pull/3667) [`80398a9`](https://github.com/LTplus-AG/ifc-lite/commit/80398a944093e3607944c70803b82d64fc372cba) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Emit the schema-required `<ExtensionSchema>` in BCF 2.1 `project.bcfp`.
  
  BCF 2.1's `project.xsd` declares `<ProjectExtension>` as the sequence `Project?`, `ExtensionSchema` — and `ExtensionSchema` carries no `minOccurs`, so it is required. `writeProjectFile` never emitted it, so every BCF 2.1 archive this package produces shipped a `project.bcfp` that fails validation against the official schema with `Element 'ProjectExtension': Missing child element(s). Expected is ( ExtensionSchema )`. That is every archive in practice: 2.1 is `createBCFProject`'s default and every caller in this repository takes it, and `createBCFProject` always sets a project id, so `project.bcfp` is always written. It is now emitted as an empty `<ExtensionSchema/>`, which is a valid `xs:anyURI` and the honest value — this writer ships no `extensions.xsd`, so there is no extension schema to name. BCF 3.0 is unaffected: its `project.xsd` has no `ExtensionSchema` element at all, and none is written there.
  
  A new `interop-conformance.test.ts` validates every entry of an archive assembled only through the public helpers — `createBCFProject`, `createBCFTopic`, `createBCFComment`, `createViewpoint`, the sequence the viewer's BCF panel, `@ifc-lite/cli` and `@ifc-lite/mcp` all follow — against the vendored buildingSMART XSDs, and fails if any entry fails. The existing schema tests only validated a hand-built maximal fixture, and the `project.bcfp` violation had been pinned there as an accepted gap rather than fixed.
  
  The same reporter's archive also failed validation a second, more severe way: `markup.bcf`'s `<DueDate>` was a bare `YYYY-MM-DD` (exactly what an HTML `<input type="date">` yields, and exactly what `createBCFTopic`'s `dueDate` option accepted verbatim), and `markup.xsd` types `DueDate` `xs:dateTime` — a bare date is not a valid `xs:dateTime`. Because `markup.bcf` carries the topic itself, this is the one that made third-party tools show the issue as empty rather than merely warn on it. The writer now normalizes every `xs:dateTime` element it emits — `Topic/CreationDate`, `Topic/ModifiedDate`, `Topic/DueDate`, `Comment/Date`, `Comment/ModifiedDate` and `Header/File/Date` — through one shared helper: a bare date becomes midnight UTC on that date, an already-valid `xs:dateTime` passes through unchanged, and a value that is neither is omitted (for the optional fields, since `minOccurs="0"` makes omission schema-valid and an invalid element would poison the whole file) or refused with an error (for the two required fields, `CreationDate` and `Comment/Date`, where there is no valid element to omit). `interop-conformance.test.ts`'s fixture now sets a bare-date `dueDate`, which the previous fixture never did.

- [#3615](https://github.com/LTplus-AG/ifc-lite/pull/3615) [`9e45546`](https://github.com/LTplus-AG/ifc-lite/commit/9e455460f81f4bd463ef65116cbd89000e5539f7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Refuse to write a BCF 3.0 `PerspectiveCamera/FieldOfView` outside `visinfo.xsd`'s `(0, 180)` exclusive facet, instead of emitting a finite-but-invalid archive.
  
  `FieldOfView` is `xs:double` with `minExclusive="0"` and `maxExclusive="180"` in BCF 3.0's `visinfo.xsd`. The writer's only guard on write-side numbers, `xsdDouble`, checks finiteness — it says nothing about a value that is out of range but perfectly finite, so `0`, a negative number, or `180` and above walked straight through it and were written as-is. Every existing test that touched this field validated the *schema's* rejection of a hand-mutated string, never the writer's own behavior on an out-of-range `fieldOfView` in the input `BCFProject`; `AspectRatio`, the sibling 3.0-only facet-bearing field, already had this guard and `FieldOfView` did not.
  
  `writeBCF` now throws for a 3.0 camera whose `fieldOfView` is `<= 0` or `>= 180`, naming the viewpoint, the same policy `requireAspectRatioElement` and the `Topic/@TopicType`/`Topic/@TopicStatus` checks already apply: no safe value to invent, and no invalid archive handed back silently. BCF 2.1's own `FieldOfView` facet (`[45, 60]`) is deliberately left unenforced — its schema annotation says that limitation will be dropped and viewers should expect values outside it.

- [#3599](https://github.com/LTplus-AG/ifc-lite/pull/3599) [`06f81fe`](https://github.com/LTplus-AG/ifc-lite/commit/06f81fe10ba35a5b8edc7848017017f1f4d045ea) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Escape `BCFProject.projectId` when writing `project.bcfp`.
  
  `writeProjectFile` interpolated `projectId` directly into the `<Project ProjectId="...">` attribute without XML-escaping, unlike every other free-text field the writer emits (Title, Description, Comment, Author, AssignedTo, Labels, Stage, DocumentReference names, and `project.bcfp`'s own `<Name>`). A `projectId` containing `"` broke the attribute's own quoting; a bare `&` or `<` made the whole `.bcfzip` non-well-formed XML, which a strict external reader (Solibri, BIMcollab, usBIM) rejects outright rather than opening the file.
  
  `readBCF` now also unescapes `ProjectId` on the way back in, matching the write-side fix — otherwise a read-modify-write round trip on an escaped value would double-escape it (`&` -> `&amp;` -> `&amp;amp;`) on the next write.

- [#3891](https://github.com/LTplus-AG/ifc-lite/pull/3891) [`3e117c2`](https://github.com/LTplus-AG/ifc-lite/commit/3e117c249e792362ee5ec7eb722cf400ee18940a) Thanks [@louistrue](https://github.com/louistrue)! - `writeBCF` no longer adds explicit directory entries (`<topic guid>/`) to the archive. That entry was the one structural difference between an export Solibri refused and the same topic re-exported by BIMcollab, which Solibri opened ([#3612](https://github.com/LTplus-AG/ifc-lite/issues/3612)); every file path already carries its folder, and the BCF spec never asks for directory entries.

- [#3864](https://github.com/LTplus-AG/ifc-lite/pull/3864) [`2329b20`](https://github.com/LTplus-AG/ifc-lite/commit/2329b20506160171da97af7d4dd0cd76ab85f13f) Thanks [@louistrue](https://github.com/louistrue)! - `createBCFFromIDSReport({ version: '3.0' })` now produces a writable archive.
  Computed cameras carry an `AspectRatio` (required by BCF 3.0's `visinfo.xsd`),
  taken from a new `aspectRatio` export option that defaults to 16/9, the
  convention when no viewport exists. Per-specification grouping frames the union
  of the failing entities' bounds instead of getting no camera at all. Without
  `entityBounds` there is nothing to compute a camera from, so the export is
  refused up front, naming the topic and the option that fixes it, rather than
  failing later inside `writeBCF` with only a generated viewpoint GUID to go on.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.
- Updated dependencies [[`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`82343f7`](https://github.com/LTplus-AG/ifc-lite/commit/82343f75dd2e6029946cbcd0990d3f8fd38a26ad), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c)]:
  - @ifc-lite/encoding@2.2.0

## 2.0.1

### Patch Changes

- [#3328](https://github.com/LTplus-AG/ifc-lite/pull/3328) [`e8c0d71`](https://github.com/LTplus-AG/ifc-lite/commit/e8c0d715de5152c885ddd3b121237d1f17a7fd1d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Write BCF viewpoint cameras in the order and cardinality each schema declares, and refuse non-finite numbers rather than writing them.
  
  `visinfo.xsd` disagrees between versions, and the writer followed neither:
  
  - BCF 2.1 lists `OrthogonalCamera` before `PerspectiveCamera` in
    `VisualizationInfo`'s `xs:sequence`. The writer emitted the perspective
    camera first, so a viewpoint carrying both cameras produced a `.bcfv` that
    fails 2.1 validation ("Element 'OrthogonalCamera': This element is not
    expected"). Both cameras are now written orthogonal-first.
  - BCF 3.0 replaced that pair with an `xs:choice` carrying no `minOccurs` and no
    `maxOccurs` — exactly one camera, required. The writer emitted both when both
    were set, and none when neither was; the latter is what `createBCFFromIDSReport`
    produces for every failing entity whenever no `entityBounds` are supplied.
    Writing a 3.0 archive now fails with an error naming the viewpoint rather than
    producing markup no conforming reader has to accept.
  
  Separately, every number the writer emits under an XSD numeric type is now
  required to be finite. `Camera/AspectRatio` was guarded with `!(aspectRatio > 0)`,
  and `Infinity > 0` is `true`, so `Infinity` was written verbatim and xmllint
  rejected the archive: "Element 'AspectRatio': 'Infinity' is not a valid value of
  the atomic type 'PositiveDouble'". The same gap was unguarded on `FieldOfView`,
  `ViewToWorldScale`, `Bitmap/Height`, `Topic/Index` and every camera, line,
  clipping-plane and bitmap coordinate. `NaN` needs the same guard for a different
  reason: `xs:double` accepts the lexical form `"NaN"`, so those archives validate
  while carrying a number the reader drops on the way back in. All of these now
  throw, naming the field and the viewpoint or topic.
  
  **BCF 3.0 impact on `createBCFFromIDSReport`.** At `version: '3.0'` this
  function now has no working configuration. Nothing in this repository populates
  `aspectRatio` — `computeCameraFromBounds` sets `fieldOfView` but no aspect
  ratio, and `ViewerCameraState` carries none — so a report exported with
  `entityBounds` throws on the required `AspectRatio`, and one exported without
  them throws on the required camera. Before this change the second case did not
  throw; it wrote one schema-invalid `.bcfv` per topic instead. Callers at 3.0
  must supply an `aspectRatio` on the camera; BCF 2.1 export is unaffected, and
  whether the reporter should synthesise a default aspect ratio is left open
  rather than decided here.

## 2.0.0

### Major Changes

- [#3096](https://github.com/LTplus-AG/ifc-lite/pull/3096) [`e19aa0e`](https://github.com/LTplus-AG/ifc-lite/commit/e19aa0ef271eccc7f2f6862b8580e9f98dbd1a66) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Validate real `.bcfzip` output against buildingSMART's published BCF XSDs. That check found eleven schema violations in our output; nine are fixed here and two are reported below as needing a decision this change cannot make.
  
  Every existing test in this package is `parse(write(x)) === x`. That check cannot see a field both sides get wrong the same way — the writer and the reader agree with each other, not with the format. buildingSMART's `markup.xsd`, `visinfo.xsd`, `project.xsd` and `version.xsd` are an authority independent of this codebase, so they can. They are now vendored verbatim under `src/__fixtures__/schemas/` (CC BY-ND 4.0, which permits unmodified redistribution with attribution; see the `UPSTREAM_LICENSE` beside them) and `src/schema-validation.test.ts` writes a maximal archive — every optional field set, a distinct value in every position, cameras on a schema boundary — and validates each entry through `xmllint-wasm`, a WebAssembly libxml2 build with no native dependencies and no network access. It is a `devDependency` pinned to an exact version; nothing ships in the published package.
  
  **BCF 2.1 — affects every archive ifc-lite writes by default,** since `createBCFProject` defaults to 2.1 and both `@ifc-lite/cli` and `@ifc-lite/mcp` use that default:
  
  - **Viewpoint bitmaps used a container that does not exist in BCF 2.1.** `visinfo.xsd` repeats `<Bitmap>` directly under `<VisualizationInfo>` and names the per-entry format element `<Bitmap>` as well (`<Bitmap><Bitmap>PNG</Bitmap><Reference>…`). The writer emitted the BCF 3.0 shape — a `<Bitmaps>` wrapper with `<Format>` children — for both versions, so no 2.1 archive we wrote had schema-valid bitmaps. The reader matched the same non-2.1 shape, and required the wrapper to be present at all (`if (!bitmapsMatch) return bitmaps`), so it dropped every bitmap from a conformant 2.1 file written by any other tool. Its inner match was also a plain non-greedy `<Bitmap>…</Bitmap>`, which on the real 2.1 shape terminates at the nested format tag's closing tag rather than the entry's. Verified against buildingSMART's own `release_2_1` conformance archives: before this change, `readBCF` recovered 0 bitmaps across all 124 of them; after, it recovers the 2 that the `v2.1/Markup/MaximumInformation` fixture contains.
  
  **BCF 3.0 — the `bcf.version`, `project.bcfp` and `.bcfv` writers ignored the version argument entirely** and emitted 2.1 shapes into 3.0 archives:
  
  - `<Version>` in 3.0's `version.xsd` has an empty content type, so `<DetailedVersion>` is not allowed. It must be written self-closing: libxml2 reports even the whitespace inside a `<Version>…</Version>` pair as character content against an empty content model.
  - 3.0's `project.xsd` renames the root element from `<ProjectExtension>` to `<ProjectInfo>`.
  - 3.0's `markup.xsd` gives `<Labels>` a single container holding `<Label>` children, rather than repeating `<Labels>` per value, and groups `<RelatedTopic>` under a `<RelatedTopics>` wrapper.
  - 3.0's `visinfo.xsd` moves `<ViewSetupHints>` inside `<Visibility>` (its `Components` admits only `Selection`, `Visibility`, `Coloring`), adds an inner `<Components>` level inside each `<Color>`, and lowercases the `BitmapFormat` enum to `png`/`jpg`. `BCFBitmap.format` keeps its `'PNG' | 'JPG'` type; only the wire value is lowercased.
  - 3.0 requires `<AspectRatio>` (a positive double) on both camera types. Writing a 3.0 file without one now throws rather than emitting an invalid archive, matching the existing `Topic/@TopicType` and `Topic/@TopicStatus` checks — there is no safe default aspect ratio to invent. Note that `cameraToPerspective`/`cameraToOrthogonal` cannot supply one, as `ViewerCameraState` carries no aspect ratio; a 3.0 caller must set it on the camera.
  
  BCF 2.1 output is otherwise byte-identical to before.
  
  Two gaps this check found are reported but deliberately **not** fixed here, because neither has a contained fix:
  
  - **BCF 2.1 `project.bcfp` omits the schema-required `<ExtensionSchema>`.** `project.xsd` makes it a required child of `<ProjectExtension>`, so every 2.1 archive we write that has a project id or name fails validation. Emitting the element honestly means shipping an `extensions.xsd` in the archive, and a conformant BCF 2.1 `extensions.xsd` is an `xs:redefine` of buildingSMART's `markup.xsd` — a licensing and packaging decision. Emitting the reference without the file would only trade a schema error for a dangling one. `BCFProject.extensions` is currently dropped on write entirely, which is the same gap seen from the data side. `schema-validation.test.ts` pins the exact error so the gap stays visible and cannot change unnoticed.
  - **`cameraToPerspective` clamps field of view to `[1, 179]`**, which is BCF 3.0's range; 2.1's `visinfo.xsd` restricts `FieldOfView` to `[45, 60]`. Clamping to the narrower 2.1 range would silently distort the stored camera, and 2.1's own schema annotation says the limit "will be dropped in the next release and viewers should be expect values outside this range" — buildingSMART's own conformance archives contain values above 60. Which way to resolve that is a judgement call, not a bug fix.

### Patch Changes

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

- [#2898](https://github.com/LTplus-AG/ifc-lite/pull/2898) [`ddf9f1d`](https://github.com/LTplus-AG/ifc-lite/commit/ddf9f1da830cef5f941ea09e8aee19624e9def3a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix BCF 3.0 markup.bcf writing and reading the wrong `Comments`/`Viewpoints` structure.
  
  buildingSMART's BCF 3.0 `markup.xsd` moves `Comments` and `Viewpoints` inside `<Topic>` (each wrapped in its own plural container, with per-entry `<ViewPoint Guid="...">` — capital P, distinct from the `<Viewpoint Guid="..."/>` a `<Comment>` uses to reference one), after `RelatedTopics`. BCF 2.1 instead keeps them as top-level `<Markup>` siblings after `</Topic>`, in schema order `Comment*` then `Viewpoints*`.
  
  The writer previously emitted the 2.1-shaped flat siblings — `Viewpoints` before `Comment` — unconditionally for both versions, which is schema-invalid at 3.0 and out of order at 2.1. The reader's markup lookup only matched the 2.1 top-level `<Viewpoints Guid="...">` shape, so on a genuine 3.0 file the per-viewpoint snapshot filename was silently dropped and resolution fell back to guessing our own `Snapshot_<guid>` naming convention. Verified empirically against buildingSMART/BCF-XML's own release_3_0 conformance fixture (`Test Cases/v3.0/Visualization/Perspective camera`): before the reader fix, the snapshot referenced by that fixture's `markup.bcf` was not attached to the parsed viewpoint.

- [#3089](https://github.com/LTplus-AG/ifc-lite/pull/3089) [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix three BCF fields the writer emits correctly but the reader silently dropped.
  
  Each one was invisible to the existing round-trip tests because no fixture ever populated it: `parse(write(x)) === x` held only because both sides saw `undefined`.
  
  - **`ViewSetupHints`.** `visinfo.xsd` puts `SpacesVisible` / `SpaceBoundariesVisible` / `OpeningsVisible` on `Components`. The writer emits them; no reader path looked for them, so every hint was lost on read. An attribute the file omits now stays `undefined` rather than collapsing to `false`.
  - **`BimSnippet` attribute order.** The reader's regex anchored `SnippetType` to the first attribute position — which our own writer always satisfies — so a spec-correct file that writes `IsExternal` first had its entire snippet dropped. XML attribute order is not semantically significant. `IsExternal` now also accepts the `xs:boolean` `1`/`0` forms, matching how the `Header`/`File` flag is already read.
  - **A project `Name` containing XML metacharacters.** `project.bcfp` is written with `escapeXml` but was read back with a raw regex instead of the shared `extractElement` helper, so the escape had no inverse: `A & B` came back as the literal `A &amp; B`, and each re-export escaped it again.
  
  Covered by round-trip tests that set every affected field, plus two tests that feed the reader third-party-shaped XML directly rather than our own writer's output.

- [#2982](https://github.com/LTplus-AG/ifc-lite/pull/2982) [`4a8fe77`](https://github.com/LTplus-AG/ifc-lite/commit/4a8fe77707127d251702610490f53430610e4ef7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two ways `createBCFFromIDSReport` could drop IDS validation failures from the exported BCF file with no trace:
  
  - A specification that fails on cardinality alone (its applicability matched zero entities and `minOccurs` required at least one — e.g. a required element type entirely missing from the model) produces an empty `entityResults`. The `per-entity` (default) and `per-requirement` grouping strategies iterate `entityResults` to build topics, so this kind of failure never became a topic at all: the validator correctly counted the specification as failed, but the exported BCF file showed nothing for it. Both strategies now emit a topic for a cardinality-only failure, the same way `per-specification` grouping already did.
  - `maxTopics` (default 1000) cut generation off with a bare early return in all three grouping strategies, silently dropping the remaining entities/specifications/requirements past the cap. `MAX_COMMENTS_PER_TOPIC` already handles its own, narrower truncation (comments within one topic) with an "... and N more" note; `maxTopics` now gets the same treatment via a synthetic `Info` topic recording how many further items were cut off.
- Updated dependencies [[`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330)]:
  - @ifc-lite/encoding@2.1.0

## 1.18.2

### Patch Changes

- [#2900](https://github.com/LTplus-AG/ifc-lite/pull/2900) [`b9faf82`](https://github.com/LTplus-AG/ifc-lite/commit/b9faf8296f86943914c30550af8131fee250d4c8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fail `writeBCF` for a BCF 3.0 topic missing `TopicType` or `TopicStatus` instead of silently emitting invalid markup.
  
  buildingSMART/BCF-XML `markup.xsd` (`release_3_0`) tightens both attributes
  from optional (2.1) to `use="required"`:
  
  ```
  <xs:attribute name="TopicType" type="NonEmptyOrBlankString" use="required"/>
  <xs:attribute name="TopicStatus" type="NonEmptyOrBlankString" use="required"/>
  ```
  
  `BCFTopic.topicType`/`topicStatus` are optional in our type, and the writer
  previously omitted the attribute entirely when either was unset, at both
  versions -- valid for 2.1, but schema-invalid for 3.0. Every first-party call
  site (`createBCFTopic`, the viewer's topic form, the IDS-to-BCF reporter, the
  clash bridge) already defaults both fields, so the gap was unreachable from
  the shipped app; it is reachable from the public `@ifc-lite/bcf` API
  (`createBCFProject({version:'3.0'})` + a hand-built `BCFTopic` +
  `addTopicToProject` + `writeBCF`), which SDK/script consumers can call
  directly.
  
  `writeBCF` now throws when writing a 3.0 topic without `topicType` or
  `topicStatus`, naming the missing attribute and the topic's guid, rather than
  inventing a default status the caller never chose -- a fabricated "Open" or
  "Issue" would misrepresent a topic's real state to every downstream
  consumer that reads `TopicStatus` for workflow logic. 2.1 output is
  unaffected; both attributes stay optional there.

- [#2758](https://github.com/LTplus-AG/ifc-lite/pull/2758) [`8f89331`](https://github.com/LTplus-AG/ifc-lite/commit/8f893311b170a983e160737bd9479c3caf961911) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `readBCF` silently dropping topics from spec-legal BCF files written by other tools.
  
  `reader.ts`'s regexes for `<Topic>`, `<RelatedTopic>`, `<Comment>`, and the
  comment's `<Viewpoint>` reference required `Guid` to be the attribute
  immediately after the tag name. XML attribute order is not semantically
  significant, so a file written with e.g. `<Topic TopicType="Issue"
  TopicStatus="Open" Guid="topic-1">` failed to match: `readTopic` logged
  "missing Topic element" and the whole topic -- title, comments, viewpoints --
  was silently dropped with no throw and no partial result.
  
  Our own `writer.ts` always emits `Guid` first, so every self round-trip
  passed and no existing test caught this; only a file from another tool
  exposed it.
  
  Each affected site now matches the opening tag generically (`<Tag\b([^>]*)>`)
  and pulls individual attributes out of the captured attribute string with a
  new shared `extractAttr` helper, so attribute order can no longer matter at
  any of these call sites.

- [#2899](https://github.com/LTplus-AG/ifc-lite/pull/2899) [`bc179f6`](https://github.com/LTplus-AG/ifc-lite/commit/bc179f6a1091c8c307a07b31d8c30fbba140e4a9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `markup.bcf`'s `<Topic>` children being written out of `xs:sequence` order.
  
  buildingSMART's BCF `markup.xsd` `Topic` sequence — identical in release_2_1 and release_3_0 — is `Title, Priority, Index, Labels, CreationDate, CreationAuthor, ModifiedDate, ModifiedAuthor, DueDate, AssignedTo, Stage, Description, BimSnippet, ...`. The writer previously emitted `Description` right after `Title` (before `Priority`/`Index`/`Labels`/the creation and modification fields/`Stage`) and `Labels` after `Stage` (long after `Priority`/`Index`) — both schema-invalid, since `xs:sequence` enforces element order, whenever a topic actually had a `Description` or non-empty `Labels` to write (an absent `Description` or empty `Labels` produced no element to be out of order). Confirmed against buildingSMART/BCF-XML's own release_3_0 conformance fixture (`Test Cases/v3.0/Visualization/Perspective camera`), whose `markup.bcf` places `Description` right before `BimSnippet`/`DocumentReferences`, matching the schema.

- [#2900](https://github.com/LTplus-AG/ifc-lite/pull/2900) [`b9faf82`](https://github.com/LTplus-AG/ifc-lite/commit/b9faf8296f86943914c30550af8131fee250d4c8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `writeBCF` accepting a BCF 3.0 topic whose `topicType` or `topicStatus`
  is XML-whitespace-only (e.g. `'   '` or `'\t'`) and writing it verbatim.
  
  `writeMarkupFile`'s BCF 3.0 required-attribute check used a bare `!value`
  test, which is falsy only for `undefined`/`''`. `markup.xsd` types both
  attributes as `NonEmptyOrBlankString`: after XML whitespace (`#x9`, `#xA`,
  `#xD`, `#x20`) is collapsed, the value must have length >= 1, so a
  whitespace-only value is schema-invalid even though it is JS-truthy. The
  check now also rejects a value that is entirely XML whitespace, with the
  same "fail the write rather than invent a value" behavior as the
  already-existing absent-value case.

- [#2760](https://github.com/LTplus-AG/ifc-lite/pull/2760) [`48b204b`](https://github.com/LTplus-AG/ifc-lite/commit/48b204b868016aad29b694b53ac8ace5e76a0542) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `readBCF` failing to resolve a viewpoint's snapshot when `markup.bcf` names
  it with a non-buildingSMART-convention filename.
  
  `parseViewpoints` looked up each viewpoint's declared `<Viewpoint>`/`<Snapshot>`
  filenames in `markup.bcf` with a regex matching the singular tag
  `<Viewpoint Guid="...">`. The markup element that actually carries those
  filenames is plural — `<Viewpoints Guid="...">`, per the BCF 2.1/3.0 schema and
  this package's own writer (`writer.ts` `writeMarkupFile` emits exactly that tag)
  — so the regex could never match a spec-correct file, and the lookup map was
  always empty. Every snapshot resolution silently fell through to a
  filename-guessing fallback (`Viewpoint_<guid>.bcfv` → `Snapshot_<guid>.png` and
  similar patterns). That fallback happens to cover buildingSMART's own reference
  fixtures, which follow the convention, but a third-party file is free to name
  its entries however it likes; when the filenames don't match a guessed
  pattern, the snapshot markup.bcf explicitly names was silently dropped even
  though it exists in the archive.
  
  The viewpoint's own GUID was never at risk — it comes from the `.bcfv` file's
  `<VisualizationInfo Guid="...">` element directly, independent of this lookup
  — so this was a snapshot-association defect, not a GUID/identity defect.
  
  Fixed the regex to match the plural `<Viewpoints>` tag, so the markup-declared
  filename is used when present and the naming-convention fallback now only
  runs when markup.bcf genuinely doesn't declare a snapshot. Added a test using
  a synthetic third-party-shaped archive (custom filenames, spec-legal) that
  previously lost its snapshot and now resolves it, plus a regression test
  against the buildingSMART `PerspectiveCamera.bcf` fixture.

- [#2902](https://github.com/LTplus-AG/ifc-lite/pull/2902) [`5a9ecfb`](https://github.com/LTplus-AG/ifc-lite/commit/5a9ecfb6bcd3190eae4463bd8926cf38a2143496) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Harden the IDS→BCF reporter's camera-direction test so a sign-flipped viewpoint camera can't pass silently.
  
  `computeCameraFromBounds` (`ids-reporter.ts`) places the BCF viewpoint camera
  off-center and points it back at the failing entity. The only test covering
  that direction, `should point camera toward entity center`, checked just
  `Math.sqrt(x²+y²+z²) ≈ 1` — true for *any* unit vector, including one
  pointing the camera at empty space away from the entity. Reversing the
  `dx/dy/dz` sign in `computeCameraFromBounds` (camera looking away from the
  entity instead of at it) left all 48 `ids-reporter.test.ts` tests green.
  
  The test now asserts `cameraDirection` equals the normalized vector from the
  (converted) camera position to the (converted) entity center, so a reversed
  sign fails. No production code changed — `computeCameraFromBounds` already
  computes the correct direction; this closes the fixture gap that couldn't
  have caught a regression there. Confirmed by mutation: reversing the sign in
  `computeCameraFromBounds` now fails the new assertion; reverting restores 48/48.

## 1.18.1

### Patch Changes

- Updated dependencies [[`b4b3e0c`](https://github.com/LTplus-AG/ifc-lite/commit/b4b3e0cfa8ffa9185e96dc266dd6fdc3fef34797)]:
  - @ifc-lite/encoding@2.0.0

## 1.18.0

### Minor Changes

- [#2479](https://github.com/LTplus-AG/ifc-lite/pull/2479) [`d38e71f`](https://github.com/LTplus-AG/ifc-lite/commit/d38e71feb2778cc2e9a5ee333b4f01339600dc9e) Thanks [@louistrue](https://github.com/louistrue)! - Close the five remaining paths by which a non-finite value reaches camera state: gesture arguments, model bounds, the unprojection basis, the `normalize` floor that both the picking ray and the pose pass through, and a viewpoint restore's reference distance.

  The gestures validated the pose but took their arguments on trust, so a finite pose could be destroyed from the caller's side instead of the file's. `orbit`, `pan` and `moveFirstPerson` each turned a healthy pose non-finite in one call for both NaN and Infinity, and `zoom` did for NaN — its delta clamp `Math.min(|d| * s, MAX)` absorbs Infinity but not NaN, an asymmetry the rest of this family does not share. The inertia velocities are worse than one bad frame: they accumulate in place and are only spent while `Math.abs(v) > minVelocity`, which is false for NaN, so a single poisoned argument would latch orbit, pan or zoom inertia dead for the session, never applied and never decaying. The cursor-anchored zoom divides by the canvas dimensions; the old truthiness test rejected `0` and `NaN` because both are falsy, but accepted a negative width, which mirrors the anchor, and `Infinity`, which pins it to a screen edge — and it never checked the cursor coordinates at all. A non-finite gesture argument now leaves the pose exactly as it found it, and an unusable cursor anchor — a non-finite coordinate or an unusable canvas extent — degrades to the un-anchored zoom, `orthoSize` included, rather than refusing to zoom. In-app event handlers cannot produce these values — wheel and pointer deltas are browser-guaranteed finite, the SpaceMouse driver clamps its axes, the pinch delta is a subtraction rather than a division, and every canvas writer floors the drawing buffer — so the route this guards is the published one, which `docs/guide/quickstart.md` and the `create-ifc-lite` template both teach by wiring raw browser input straight into these methods. `Renderer.resize` is hardened for the same reason: `canvas.width` is an IDL `unsigned long`, so it silently coerces a non-finite argument to `0`, and no pick guard in the package checks the drawing buffer.

  `frameBounds`, `zoomExtent`, `fitToBounds`, `setPresetView` and `fitBoundsAdaptive` all compute a centre and an extent from an AABB and write both into the pose — and, orthographically, into `orthoSize`, which `getOrthoSize()` reads and a saved viewpoint persists, so a bad fit outlived the session. The bounds are not caller-authored constants: every AABB accumulator in the package seeds `min = +Infinity, max = -Infinity` and narrows on a bare comparison, which is false for a non-finite vertex, so a mesh with no finite vertex hands out that inverted sentinel as if it were a real box — `model-bounds-tracker.test.ts` already pinned exactly that value — and `Scene.getEntityBoundingBox` neither filters it nor declines to cache it. An unusable box is now rejected and the camera keeps the pose it had, which is the same policy `setAspect`, `setFOV` and `setOrthoSize` settled on; there is no meaningful clamp for an infinite extent and no previous bounds to fall back to at these stateless entry points. A _degenerate_ box — a flat wall, a single point — is explicitly still framed. The two writers that bypassed `setOrthoSize` (the orthographic zoom and the animator's interpolation) now go through the same clamp, which also catches the reachable overflow of a legitimately huge half-height scaled by one more zoom-out notch.

  `unprojectToRay` returned a `(NaN, NaN, NaN)` ray origin for a non-finite `camera.up`, for both flavours, while the rendered frame stayed perfectly finite. That value leaves the package into picking and measurement, which test hits with comparisons — all false against NaN — so the click read as empty space rather than as an error. The orthographic branch was rebuilding its own screen basis with none of `lookAt`'s degeneracy handling, and that is what settles the design question: because `lookAt` substitutes a deterministic basis when `up` carries no usable orientation, there _is_ a well-defined frame on screen, and the ray must belong to it. `viewBasis` is now the single source of both, so they cannot drift; returning `null` instead would have failed a pick on a frame the user can see and pushed a branch onto every caller of a published API. The same function supplies the ray origin, so a non-finite camera position no longer produces a ray for a pose that was never rendered, and a viewport with no extent reads as a centred cursor rather than as an infinite one.

  The last member of the family is the floor inside `normalize` itself, in both copies of it: `MathUtils.normalize` (published) floored on `len < 1e-10` and the camera controls' private copy on `len > 1e-10`. Both are magnitude tests, so an infinite length passes them, and scaling by `1 / Infinity` turns an infinite component into NaN while the finite ones go to a clean `0` — a result that is neither finite nor the zero vector every caller falls back on, so the degenerate-case branch could not see it. Both are reached from inputs that are finite throughout, which is why no earlier guard in this family caught them: `MathUtils.invert` stores its result in a `Float32Array`, so an inverse component past 3.4e38 saturates to `Infinity` and `unprojectToRay` returned a direction of `{NaN, 0, -0}` — the silent picking miss again, this time in the perspective branch; and `cross(forward, up)` overflows component-wise for an `up` at the top of the double range, which put NaN into all six coordinates of `position` and `target` on one cursor-anchored wheel notch, past an `isUsableUp` that is a finiteness test and therefore accepts `Number.MAX_VALUE`. `normalize` is now total in both places: everything it cannot normalize is the zero vector, which is what its callers already handle.

  On the BCF side, `parsePoint` extracted coordinates with a bare `parseFloat`, which has no out-of-band failure value: `"NaN"` parses to `NaN` and the well-formed literal `"1e999"` parses to `Infinity`. A coordinate, `FieldOfView` or `ViewToWorldScale` that is not a real number is now reported the same way a missing element already was, so the camera is dropped and the rest of the viewpoint — selection, visibility, clipping, snapshot — still applies; every call site already handled that signal, so this adds no new branch. Separately, the conversions that turn a viewpoint into a viewer pose take the viewer's live `camera.getDistance()` as their reference distance, and that value is raw by contract, so once a pose was broken by any route every restore computed `target = viewPoint + direction * NaN` — meaning restoring a known-good viewpoint, the obvious way out, could not repair the camera. `perspectiveToCamera`, `orthogonalToCamera` and `computeMarkerPositions` now fall back to their documented defaults for a reference distance that is not usable, which is one guard at the sink every restore path funnels through rather than one per app-layer consumer; there are six of those, and guarding them individually is the arrangement that produced the gap.

### Patch Changes

- Updated dependencies [[`eb39b27`](https://github.com/LTplus-AG/ifc-lite/commit/eb39b27f5eba186b23b3a683c25fff2c60084d9c), [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171)]:
  - @ifc-lite/encoding@1.16.0

## 1.17.0

### Minor Changes

- [#2315](https://github.com/LTplus-AG/ifc-lite/pull/2315) [`1843d9f`](https://github.com/LTplus-AG/ifc-lite/commit/1843d9f13a7a10183f780ae0a1df9dd225938e73) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix BCF 3.0 `BimSnippet` and `DocumentReference` being written and read in the BCF 2.1 shape, which made our 3.0 output schema-invalid and silently dropped or corrupted the equivalent fields when reading a spec-correct 3.0 file from another vendor's tool.

  Three divergences between the two schema versions were unhandled (all per `buildingSMART/BCF-XML` `markup.xsd`):

  - `BimSnippet`'s external flag is `isExternal` in 2.1 and `IsExternal` in 3.0. The reader only matched the lowercase spelling, so a spec-correct 3.0 file with `IsExternal="true"` read back as `isExternal: false` — a silent wrong value, not a parse failure. The writer emitted lowercase at version 3.0. The same rename is already handled for the `Header`/`<File>` attribute; this applies the identical treatment to `BimSnippet`.
  - `DocumentReference` replaced 2.1's `<ReferencedDocument>` plus `isExternal` with a choice of `<DocumentGuid>` (a reference into `project.bcfp`'s Documents) or `<Url>`, dropping `isExternal` entirely. The reader required `<ReferencedDocument>` to be present, so every reference in a 3.0 file was dropped; the writer emitted the 2.1 shape regardless of version.
  - 3.0 groups the entries under a single `<DocumentReferences>` container, while 2.1 repeats `<DocumentReference>` directly under `<Topic>`. The writer emitted the 2.1 containment at version 3.0.

  `BCFDocumentReference` gains optional `documentGuid` and `url`, and `isExternal`/`referencedDocument` become optional since 3.0 has no equivalent — hence a minor rather than a patch, as reading either field now requires a presence check.

### Patch Changes

- [#2310](https://github.com/LTplus-AG/ifc-lite/pull/2310) [`8b09cfd`](https://github.com/LTplus-AG/ifc-lite/commit/8b09cfdadafaea9806e79b73deb9119ea66b5aa4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a zip-slip hazard in `writeBCF`: a viewpoint GUID is parsed unvalidated from untrusted markup XML on read, and was used verbatim in the `Viewpoint_<guid>.bcfv` / `Snapshot_<guid>.*` zip entry names. A crafted GUID containing `../` on a read-modify-save (e.g. `ifc-lite bcf add-comment`) could write a zip entry outside the archive root. The topic GUID already went through a sanitizer for the same reason; the viewpoint GUID now goes through the same sanitizer, computed once per viewpoint so the markup `<Viewpoint>` filename reference and the actual zip entry always agree.

  ifc-lite's own reader is in-memory and unaffected by this; the risk is a re-exported `.bcfzip` containing entries with literal `../` segments that could escape the archive root in a downstream tool that extracts entries by joining names onto a directory.

- Updated dependencies [[`273b068`](https://github.com/LTplus-AG/ifc-lite/commit/273b06827ef1469f63c396d204474a9f2400c642)]:
  - @ifc-lite/encoding@1.15.1

## 1.16.3

### Patch Changes

- [#1772](https://github.com/LTplus-AG/ifc-lite/pull/1772) [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7) Thanks [@louistrue](https://github.com/louistrue)! - Harden BCF archive I/O and the CSV formula-injection guard.

  BCF writer now sanitizes a topic GUID before using it as a zip folder name, so a GUID parsed from untrusted markup (`../../evil`) can no longer traverse outside the archive root on a read-modify-save (zip-slip). Sanitized names that collide (`a?b` and `a:b` both map to `a_b`) are disambiguated with a hash of the original GUID plus a counter backstop, so no topic silently overwrites another. BCF reader now caps the compressed input size, the raw zip record count (scanned from the buffer, so duplicate-pathname floods that JSZip dedupes to one visible entry are still counted), and the declared expanded size; because declared sizes are attacker-controlled, the expansion cap is additionally enforced on the ACTUAL decompressed bytes as entries stream out, aborting mid-entry. Entries declaring invalid (negative-reading) sizes are rejected outright.

  The lists CSV export formula-injection guard no longer quotes genuine numeric cells: `-0.35` and `+1` export unquoted (summable in Excel), while real injection vectors (`=`, `@`, tab/CR, and a leading `-`/`+` that is not a plain number such as `-cmd` or `-1+cmd`) are still prefixed with an apostrophe.

- Updated dependencies [[`0d400ed`](https://github.com/LTplus-AG/ifc-lite/commit/0d400edd61a71108c2affd0923fb561affbfe9fe)]:
  - @ifc-lite/encoding@1.14.11

## 1.16.2

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a)]:
  - @ifc-lite/encoding@1.14.10

## 1.16.1

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/encoding@1.14.9

## 1.16.0

### Minor Changes

- [#1619](https://github.com/LTplus-AG/ifc-lite/pull/1619) [`6be7ad4`](https://github.com/LTplus-AG/ifc-lite/commit/6be7ad477e1f20d6ba1a90e5b5db4645fc48a960) Thanks [@louistrue](https://github.com/louistrue)! - `BCFTopic` gains an optional `header?: BCFHeaderFile[]` field: the source IFC file(s) a topic refers to (markup `<Header>`), one entry per distinct model a federated topic spans, so a topic round-trips the provenance of every model it touches (issue [#1591](https://github.com/LTplus-AG/ifc-lite/issues/1591)).

  `writeBCF` now emits the `<Header>` block (version-correct: BCF 2.1 nests `<File>` directly, BCF 3.0 wraps them in `<Files>`), and `readBCF` parses it back into `topic.header`. Both are additive: topics without header files emit no `<Header>` element and existing markup output is unchanged.

## 1.15.7

### Patch Changes

- [#1548](https://github.com/LTplus-AG/ifc-lite/pull/1548) [`ec89d3f`](https://github.com/LTplus-AG/ifc-lite/commit/ec89d3f871f54b58fbfe32915ac6304505de1174) Thanks [@louistrue](https://github.com/louistrue)! - Fix BCF round-trip data loss. On read, XML entities in titles, descriptions, comments, and labels are now unescaped, so `&`, `<`, `>`, `"`, `'` come back exactly as written instead of as literal entities. The comment parser no longer truncates every comment to an empty string: the outer `<Comment Guid="...">` wrapper shares its tag name with its nested `<Comment>` text field, so the parser now slices each wrapper's span up to the next wrapper (or end of markup) and takes the last `</Comment>` as its real close. That is robust across BCF 2.1 and 3.0 (where comments sit inside a `<Comments>` container) and tolerates unknown vendor elements, so no comment is silently dropped. On write, `BimSnippet` (when it carries the schema-required `ReferenceSchema`) and `DocumentReference` are now emitted; they were parsed and typed but never written, so they were silently dropped on every export.

## 1.15.6

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/encoding@1.14.7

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

## 1.15.4

### Patch Changes

- [#831](https://github.com/LTplus-AG/ifc-lite/pull/831) [`8b48495`](https://github.com/LTplus-AG/ifc-lite/commit/8b48495bc65c8ca778c3b60f271108f641fafe02) Thanks [@jonatanjacobsson](https://github.com/jonatanjacobsson)! - Color 3D BCF topic markers by topic status instead of priority, and match the active-marker pulse ring to the status color.

## 1.15.3

### Patch Changes

- [#513](https://github.com/louistrue/ifc-lite/pull/513) [`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162) Thanks [@louistrue](https://github.com/louistrue)! - Add CesiumJS 3D Tiles integration with synchronized camera controls, and expose renderer camera state for external consumers.

## 1.15.2

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/encoding@1.14.6

## 1.15.1

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

- Updated dependencies [[`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7)]:
  - @ifc-lite/encoding@1.14.5

## 1.15.0

### Minor Changes

- [#422](https://github.com/louistrue/ifc-lite/pull/422) [`506c65d`](https://github.com/louistrue/ifc-lite/commit/506c65da730a655ad6745a8e7a063435f335ff0d) Thanks [@louistrue](https://github.com/louistrue)! - Add 3D BCF topic marker overlay that positions markers above referenced geometry, tracks camera movement in real-time, and supports click/hover interactions with the BCF panel

### Patch Changes

- [#422](https://github.com/louistrue/ifc-lite/pull/422) [`506c65d`](https://github.com/louistrue/ifc-lite/commit/506c65da730a655ad6745a8e7a063435f335ff0d) Thanks [@louistrue](https://github.com/louistrue)! - Fix XSS vulnerability by escaping marker status text before HTML injection in overlay renderer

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

## 1.4.0

### Minor Changes

- 0191843: feat: Add BCF (BIM Collaboration Format) support

  Adds full BCF 2.1 support for issue tracking and collaboration in BIM workflows:

  **BCF Package (@ifc-lite/bcf):**

  - Read/write BCF 2.1 .bcfzip files
  - Full viewpoint support with camera position, components, and clipping planes
  - Coordinate system conversion between Y-up (viewer) and Z-up (IFC/BCF)
  - Support for multiple snapshot naming conventions
  - IFC GlobalId mapping for component references

  **Viewer Integration:**

  - BCF panel integrated into properties panel area (resizable, same layout)
  - Topic management with filtering and status updates
  - Viewpoint capture with camera state, selection, and snapshot
  - Viewpoint activation with smooth camera animation and visibility state
  - Import/export BCF files compatible with BIMcollab and other tools
  - Email setup nudge in empty state for easy author configuration
  - Smart filename generation using model name for downloads

  **Renderer Fixes:**

  - Fix screenshot distortion caused by WebGPU texture row alignment
  - Add GPU-synchronized screenshot capture for accurate snapshots

  **Parser Fixes:**

  - Extract GlobalIds for all geometry entities (not just spatial) to enable BCF component references

  **Bug Fixes:**

  - Fix BCF viewpoint visibility not clearing isolation mode
  - Add localStorage error handling for private browsing mode
  - Fix BCF XML schema compliance for BIMcollab compatibility:
    - Correct element order (Selection before Visibility)
    - Move ViewSetupHints to Components level (not inside Visibility)
    - Write OriginatingSystem/AuthoringToolId as child elements (not attributes)
    - Always include required Visibility element
