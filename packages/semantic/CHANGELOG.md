# @ifc-lite/semantic

## 0.3.0

### Minor Changes

- [#12932](https://github.com/LTplus-AG/ifc-lite/pull/12932) [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded, fuel-metered, memory-capped RDF/SPARQL/SHACL rule evaluation for extensions (`semantic.evaluate` capability, `bim.semantic.evaluate()` sandbox bridge, `@ifc-lite/wasm/semantic` metered Oxigraph WebAssembly payload, bounded SHACL-to-SPARQL compiler and runner in `@ifc-lite/semantic`, and a disposable Web Worker runner in `@ifc-lite/viewer`).

### Patch Changes

- [#13475](https://github.com/LTplus-AG/ifc-lite/pull/13475) [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.
- Updated dependencies [[`ab4b240`](https://github.com/LTplus-AG/ifc-lite/commit/ab4b24066b1ae4e6f40922ed999a33538c7d5a62), [`eb1485a`](https://github.com/LTplus-AG/ifc-lite/commit/eb1485a01f3a50116f3a3710d5d80dbe344bc89f), [`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b), [`3414034`](https://github.com/LTplus-AG/ifc-lite/commit/34140348e828c38d8953771956d56e002cf933c0), [`f97ea34`](https://github.com/LTplus-AG/ifc-lite/commit/f97ea3441870a86392d1376063eb88001b5fb7a3), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`80f0a39`](https://github.com/LTplus-AG/ifc-lite/commit/80f0a39a437326acdfb77f19553a93d0d0180682), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`c3d727c`](https://github.com/LTplus-AG/ifc-lite/commit/c3d727c5c3d2872a230204a313a742fe6b7400ad), [`6b45973`](https://github.com/LTplus-AG/ifc-lite/commit/6b45973e9cd74bfc4ed77430ef04cd966bd9fde5), [`8465c33`](https://github.com/LTplus-AG/ifc-lite/commit/8465c335b4a17ff54a80ffef4696e7c41a1132c8), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`7e6b50a`](https://github.com/LTplus-AG/ifc-lite/commit/7e6b50a0f4d5b2c124fc7c6b9961c1fb88fe999b), [`80872e8`](https://github.com/LTplus-AG/ifc-lite/commit/80872e8cd26d5deb43c7cd66d82ec13ffcecf8cb), [`960c166`](https://github.com/LTplus-AG/ifc-lite/commit/960c166be61401b1cf72e158719116ac86f3ecd6), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`140a715`](https://github.com/LTplus-AG/ifc-lite/commit/140a7154484e187ccf91dcd71dcb4d216a65c011), [`0e81087`](https://github.com/LTplus-AG/ifc-lite/commit/0e81087a2068c683a4f2e716d156d11ad76c1ff9), [`9ab8730`](https://github.com/LTplus-AG/ifc-lite/commit/9ab87304a3a72e06cd6be5959408aba342b2dd7b), [`458b062`](https://github.com/LTplus-AG/ifc-lite/commit/458b0626bfa9dff2d569d17f93a37879c921529e), [`643b45f`](https://github.com/LTplus-AG/ifc-lite/commit/643b45f0ff93ae07327bd912b040352de1b12b47), [`5f45282`](https://github.com/LTplus-AG/ifc-lite/commit/5f452826e363c28a3062f3d0933434f0a9b7d609), [`30fc397`](https://github.com/LTplus-AG/ifc-lite/commit/30fc3975b284e3ad22c9f9fffe9e882087a1d213), [`4bf465e`](https://github.com/LTplus-AG/ifc-lite/commit/4bf465eb86c1f572ea93063cbbb5637b321d2c9a), [`6efea2d`](https://github.com/LTplus-AG/ifc-lite/commit/6efea2ddc17dc679b7dc365c09a2ac41a0bd3f72), [`faf9c47`](https://github.com/LTplus-AG/ifc-lite/commit/faf9c477d435685bb12c06e6cb83bf0cdbd520d6), [`129a296`](https://github.com/LTplus-AG/ifc-lite/commit/129a296fb19fc5aa707f9611a71bbe177876f248), [`e9b889a`](https://github.com/LTplus-AG/ifc-lite/commit/e9b889a5e861d06418a4ec406f12a53168848273), [`9ce555c`](https://github.com/LTplus-AG/ifc-lite/commit/9ce555c823bff035e286d2e70847c715db5ba26a), [`313e2c4`](https://github.com/LTplus-AG/ifc-lite/commit/313e2c43aef7194cf71d3af8418fbdde25010b16), [`f2e7911`](https://github.com/LTplus-AG/ifc-lite/commit/f2e7911a34cf3d905f7628766aa192ce5e6d54cd), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617), [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb), [`147bdb2`](https://github.com/LTplus-AG/ifc-lite/commit/147bdb28d5468bd1114b9f0da4b0a7456ea919b0), [`5f3c901`](https://github.com/LTplus-AG/ifc-lite/commit/5f3c9012a0e495a96698c142ff3d19bd62ab209d), [`dd649a8`](https://github.com/LTplus-AG/ifc-lite/commit/dd649a8092dd7ecca37985368ced162667cefda4), [`01da177`](https://github.com/LTplus-AG/ifc-lite/commit/01da177ee0df416b95ee027bfaca08b6925230e4), [`4cd1427`](https://github.com/LTplus-AG/ifc-lite/commit/4cd1427c4cb8deed2da5ede2d40b356351a976be), [`4749f3f`](https://github.com/LTplus-AG/ifc-lite/commit/4749f3f5cae11a5c3868161524c137feaeb23f07), [`b78fbdf`](https://github.com/LTplus-AG/ifc-lite/commit/b78fbdffdb7ab1b62bbc8fb4b33d5a168db96ea9)]:
  - @ifc-lite/wasm@17.0.0
  - @ifc-lite/sandbox@4.2.0
  - @ifc-lite/extensions@0.14.0

## 0.2.6

### Patch Changes

- Updated dependencies [[`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102), [`2630abe`](https://github.com/LTplus-AG/ifc-lite/commit/2630abef38182a8589632956772926b6b84b8c5e), [`3c22a74`](https://github.com/LTplus-AG/ifc-lite/commit/3c22a746c353155c3b82bb3e62765941716f2d3c)]:
  - @ifc-lite/extensions@0.13.0
  - @ifc-lite/sandbox@4.1.0

## 0.2.5

### Patch Changes

- [#11659](https://github.com/LTplus-AG/ifc-lite/pull/11659) [`cc4f47c`](https://github.com/LTplus-AG/ifc-lite/commit/cc4f47cc58963e7e3662d1d618b8b6917e7de3fe) Thanks [@louistrue](https://github.com/louistrue)! - Match SHACL language ranges case-insensitively and at language subtag boundaries. The upgraded validator also counts Unicode code points in length constraints and patterns without a local override.
- Updated dependencies [[`2e18fe1`](https://github.com/LTplus-AG/ifc-lite/commit/2e18fe1a48ee4b8833aee757736f5f32f402314d), [`efcdab2`](https://github.com/LTplus-AG/ifc-lite/commit/efcdab2d8927c1e5804ee24fecc45356d66ef72e), [`4db4f62`](https://github.com/LTplus-AG/ifc-lite/commit/4db4f6258bc22927a4d51bd4b787c459797859c0)]:
  - @ifc-lite/sandbox@4.0.0

## 0.2.4

### Patch Changes

- Updated dependencies [[`449a837`](https://github.com/LTplus-AG/ifc-lite/commit/449a837b9846c5a978493d6f6297955f59607236), [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b), [`646946f`](https://github.com/LTplus-AG/ifc-lite/commit/646946f3c1594bf126c29ee2c59d24759304daf5), [`baf4bdd`](https://github.com/LTplus-AG/ifc-lite/commit/baf4bdd632727134c1b694bdee8f9e8d2e3b0d2f), [`d136dfb`](https://github.com/LTplus-AG/ifc-lite/commit/d136dfb006619f6c5ad0d0a04abef6bfba66e7ec)]:
  - @ifc-lite/sandbox@3.0.0

## 0.2.3

### Patch Changes

- [#8411](https://github.com/LTplus-AG/ifc-lite/pull/8411) [`58442c2`](https://github.com/LTplus-AG/ifc-lite/commit/58442c2da84df10227f79d7b2d2c08a7327bebd2) Thanks [@louistrue](https://github.com/louistrue)! - Update the n3 runtime dependency in @ifc-lite/semantic and the optional @tauri-apps/api dependency in @ifc-lite/geometry.

- [#8560](https://github.com/LTplus-AG/ifc-lite/pull/8560) [`d35bc6b`](https://github.com/LTplus-AG/ifc-lite/commit/d35bc6b247f579d6077501625bad19e756c9d5a1) Thanks [@louistrue](https://github.com/louistrue)! - Allow identity resolvers to use a caller-owned GlobalId index for batch selection while retaining model/revision ambiguity and validation rules.

## 0.2.2

### Patch Changes

- [#8239](https://github.com/LTplus-AG/ifc-lite/pull/8239) [`605f9da`](https://github.com/LTplus-AG/ifc-lite/commit/605f9da40f2d430ad48e9b2d990486232e7229fe) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Resolve the N3 `Writer.end` callback with `value ?? ''` so the package still type-checks against `@types/n3` 1.26.5 and later, which type the callback result as possibly undefined.
- Updated dependencies [[`af23dac`](https://github.com/LTplus-AG/ifc-lite/commit/af23dac7f84b3bdcc2a179359521600406e07c4e)]:
  - @ifc-lite/extensions@0.12.0
  - @ifc-lite/sandbox@2.12.1

## 0.2.1

### Patch Changes

- [#7488](https://github.com/LTplus-AG/ifc-lite/pull/7488) [`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update the n3 runtime dependency in @ifc-lite/semantic and the optional @tauri-apps/api dependency in @ifc-lite/geometry. Refresh happy-dom development dependencies in @ifc-lite/bcf, @ifc-lite/embed-sdk and @ifc-lite/ids, and the @anthropic-ai/sdk development dependency in @ifc-lite/ids-agent.
- Updated dependencies [[`0eeb6cb`](https://github.com/LTplus-AG/ifc-lite/commit/0eeb6cb8e6c752ba33e249820fc1f776493fc515)]:
  - @ifc-lite/sandbox@2.12.0

## 0.2.0

### Minor Changes

- [#6785](https://github.com/LTplus-AG/ifc-lite/pull/6785) [`7dfc298`](https://github.com/LTplus-AG/ifc-lite/commit/7dfc29870b0aa6a593c163592fcb84a92e5dfa19) Thanks [@louistrue](https://github.com/louistrue)! - Add explicit resource URI identity resolution using a full `{GlobalId}` template or the last URI path segment. Reuse revision/model scoping and ambiguity handling, preserve RDF identifiers, and support portable viewer configuration and reverse queries without a GlobalId property.

- [#7000](https://github.com/LTplus-AG/ifc-lite/pull/7000) [`3ae2e70`](https://github.com/LTplus-AG/ifc-lite/commit/3ae2e70f2fddd42aee87ac3402c740ccd2fa0ed9) Thanks [@louistrue](https://github.com/louistrue)! - Add `inspectReadOnlyQuery`, which applies the same read-only refusals as `assertReadOnlyQuery` and also returns the query form, the outer projected variables (or `'*'`) and the outer LIMIT, so a caller can check a drafted query against its declared shape before running it ([#6920](https://github.com/LTplus-AG/ifc-lite/issues/6920)).

- [#6645](https://github.com/LTplus-AG/ifc-lite/pull/6645) [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f) Thanks [@louistrue](https://github.com/louistrue)! - Add shared semantic datasets, profile validation, read-only SPARQL providers, portable workspaces and model revision identity strategies. Expose the canonical capability-gated network implementation through a lightweight sandbox/network entry point.

- [#6786](https://github.com/LTplus-AG/ifc-lite/pull/6786) [`f04a972`](https://github.com/LTplus-AG/ifc-lite/commit/f04a97289d3130a1d7dc9df056c8b9c5b6d25791) Thanks [@louistrue](https://github.com/louistrue)! - Support explicit authorization for exact literal loopback HTTP origins in shared networking and semantic providers, CLI queries and fixed relay upstreams. Preserve HTTPS defaults, exact host grants, redirect denial and request limits. The viewer local grant is ephemeral and cancels pending retrievals when revoked; portable local endpoint settings never restore authority.

### Patch Changes

- [#6704](https://github.com/LTplus-AG/ifc-lite/pull/6704) [`9d07c95`](https://github.com/LTplus-AG/ifc-lite/commit/9d07c9521aa28827087d73959ba5087d974a6d19) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Malformed percent-escapes and unparseable request targets no longer escape as a bare `URIError` or `TypeError`. The collab server answers a request target `new URL` rejects with 400 instead of 500, closes a websocket with a malformed room path with 4400 instead of 1011, and the blob-GC scan reads each room log by its file name instead of decoding the name into a room id (a log with a malformed name is read, or named in the abort message, instead of stopping the sweep with `URI malformed`). The MCP entity resource answers a malformed GlobalId as "no such entity", and the Speckle URL parser refuses it with its named "no usable id" error, and the semantic relay's HTTPS listener answers an unparseable request target with 400 instead of 500.
  
  Add `FilePersistence.loadLogFile(file, requireComplete?)` for reading an enumerated log by its actual path. Blob GC requires complete framing and refuses incomplete frame bodies or trailing partial headers, while ordinary room loads retain complete-prefix recovery.
- Updated dependencies [[`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849), [`0e2f612`](https://github.com/LTplus-AG/ifc-lite/commit/0e2f612fe205f08ab10314abd95f0319dba2cba5), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`29e1088`](https://github.com/LTplus-AG/ifc-lite/commit/29e1088dda6777f7086bd122208ce7bda8db1d89), [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f), [`f04a972`](https://github.com/LTplus-AG/ifc-lite/commit/f04a97289d3130a1d7dc9df056c8b9c5b6d25791), [`fe3070c`](https://github.com/LTplus-AG/ifc-lite/commit/fe3070cfb18853dd857554615160806a607dbae2), [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9)]:
  - @ifc-lite/sandbox@2.11.0
  - @ifc-lite/extensions@0.11.0
