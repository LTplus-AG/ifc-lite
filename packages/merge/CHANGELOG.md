# @ifc-lite/merge

## 0.5.7

### Patch Changes

- Updated dependencies [[`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f)]:
  - @ifc-lite/ifcx@8.0.0
  - @ifc-lite/diff@0.13.21

## 0.5.6

### Patch Changes

- Updated dependencies [[`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`9d3407c`](https://github.com/LTplus-AG/ifc-lite/commit/9d3407c9050d97641162880bef5e20c43f2b1c94), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`9d4ba59`](https://github.com/LTplus-AG/ifc-lite/commit/9d4ba593f84e238d8e4d33c59f45a20434637d2f), [`9f81d86`](https://github.com/LTplus-AG/ifc-lite/commit/9f81d86f701060075cd63cd15426aa8eebeac9d0), [`d1eabad`](https://github.com/LTplus-AG/ifc-lite/commit/d1eabad7a89585bcf19810f3b8f7399784c95306), [`ac1c46d`](https://github.com/LTplus-AG/ifc-lite/commit/ac1c46d9b804eb5beba37953d9024b5d9f9f8ebc), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`e577ed4`](https://github.com/LTplus-AG/ifc-lite/commit/e577ed49a5d7ddb58ccf320577b25a35f021fc43), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`adc7a5e`](https://github.com/LTplus-AG/ifc-lite/commit/adc7a5e82b50d634e6707f220a902441c17778d7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`6de35d2`](https://github.com/LTplus-AG/ifc-lite/commit/6de35d2071aea46d436921b0a55b958d46985542), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`024f3eb`](https://github.com/LTplus-AG/ifc-lite/commit/024f3eb2049ee6dd0de37128beb14d50883025e6), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa), [`0ff86ee`](https://github.com/LTplus-AG/ifc-lite/commit/0ff86ee61c480708eb062b753bf34cd69833b357), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459)]:
  - @ifc-lite/ifcx@7.0.0
  - @ifc-lite/diff@0.13.20

## 0.5.5

### Patch Changes

- [#15261](https://github.com/LTplus-AG/ifc-lite/pull/15261) [`0d2cc4c`](https://github.com/LTplus-AG/ifc-lite/commit/0d2cc4cb82f885282005204fe358fb379830d33d) Thanks [@louistrue](https://github.com/louistrue)! - Merging, rebasing, comparing and reverting layers stay fast when the history contains deleted or restored elements: only the elements the new layers can affect are read, instead of the whole model on every side. Two copies of a layer that share an id but differ in raw content (Unicode form of a path, derived nodes, node order) are no longer taken for identical, so a merge plans the same operations as the full computation.
- Updated dependencies [[`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`fc8c5b9`](https://github.com/LTplus-AG/ifc-lite/commit/fc8c5b91755af1f8ab0e27bfc76bd9d74aa88009)]:
  - @ifc-lite/ifcx@6.2.0
  - @ifc-lite/diff@0.13.18

## 0.5.4

### Patch Changes

- Updated dependencies [[`5301ed5`](https://github.com/LTplus-AG/ifc-lite/commit/5301ed559bb6eaf90fc1fa41178f62cddc1701ee), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`b4492f3`](https://github.com/LTplus-AG/ifc-lite/commit/b4492f381a94978b819f58e82362807f8fb9788a), [`afb9c14`](https://github.com/LTplus-AG/ifc-lite/commit/afb9c146532c42aa0b8be830def74f3623642773), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab)]:
  - @ifc-lite/diff@0.13.15
  - @ifc-lite/ifcx@6.0.0

## 0.5.3

### Patch Changes

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13404](https://github.com/LTplus-AG/ifc-lite/pull/13404) [`7be10b1`](https://github.com/LTplus-AG/ifc-lite/commit/7be10b1aa023daf6f4597d9d093fb36f17c55b91) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `@ifc-lite/merge` component-key classification, shadow conflict escalation, and component-op emission into focused internal modules with no public API change.
- Updated dependencies [[`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`f5e4ccc`](https://github.com/LTplus-AG/ifc-lite/commit/f5e4ccc449ec74332cd4cd05e29979882dab5982), [`08ca21d`](https://github.com/LTplus-AG/ifc-lite/commit/08ca21d119cb93d26516d854367f03f339f8ce04), [`5d0dac3`](https://github.com/LTplus-AG/ifc-lite/commit/5d0dac3c6fb74b97c873fe82a1ef522e1c61d040)]:
  - @ifc-lite/ifcx@5.0.0
  - @ifc-lite/diff@0.13.13

## 0.5.2

### Patch Changes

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
- Updated dependencies [[`eb2d009`](https://github.com/LTplus-AG/ifc-lite/commit/eb2d0097de9069e2707271655540fa9a3fb144c2)]:
  - @ifc-lite/ifcx@4.8.0
  - @ifc-lite/diff@0.13.11

## 0.5.1

### Patch Changes

- [#12203](https://github.com/LTplus-AG/ifc-lite/pull/12203) [`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314) Thanks [@louistrue](https://github.com/louistrue)! - A blank user ('' or whitespace only) is no longer treated as a person. The library functions treat one as absent and never throw for it; the app boundaries (CLI flags, MCP tool inputs, viewer operations) refuse it with a clear error.
  
  - `@ifc-lite/mcp`: `MCPServer` drops a blank `AuthScope.user`, so the caller is anonymous. Remote BCF publication refuses it (`PERMISSION_DENIED`) instead of opening a journal for it, it no longer matches a blank reviewer entry (its reviews are unowned, like any caller without a user), and layer provenance records `mcp-agent` instead of the blank name. `request_review` refuses a blank reviewer, and the BCF tools refuse a blank `author` / `modified_by` (`INVALID_INPUT`).
  - `@ifc-lite/bcf`: `createBCFTopic`, `createBCFComment` and `updateTopicStatus` record the default author `ifc-lite` when given a blank one, and `createBCFFromIDSReport` uses its default author; none of them throw. New export `namesAuthor(author)` is that rule, for callers that want to refuse a blank author themselves. Reading an archive is unchanged: a BCF 2.1 file's own blank author is still kept as written.
  - `@ifc-lite/ifcx`: `createProvenanceManifest` records a blank `author.principal` as `unknown` instead of keeping the blank name (an empty one used to throw). Stored manifests are not rewritten.
  - `@ifc-lite/cli`: `bcf create` and `bcf add-comment` exit with a usage error on a blank `--author`, and `layer publish`, `merge`, `revert` and `rebase` on a blank `--principal`. `layer rebase` of a layer whose stored principal is blank authors the result as `--principal` (or the default principal) instead of keeping the blank name, and the default principal skips a blank `USER`/`USERNAME`.
  - `@ifc-lite/viewer`: the `bcf.author` operation and the MCP playground's BCF tools refuse a blank author, Flow publish treats a stored blank layer author as absent, a blank author saved earlier falls back to the default, and a layer review exported with a blank topic author is written as `anonymous`.
  - `@ifc-lite/collab`, `@ifc-lite/merge`: a published, merge or revert layer's header `author` now comes from its manifest, so a blank principal reads `unknown` in both.
- Updated dependencies [[`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314)]:
  - @ifc-lite/ifcx@4.7.2
  - @ifc-lite/diff@0.13.9

## 0.5.0

### Minor Changes

- [#8111](https://github.com/LTplus-AG/ifc-lite/pull/8111) [`3474815`](https://github.com/LTplus-AG/ifc-lite/commit/347481535c31077ffbd2f39ea0e38fc446778b65) Thanks [@louistrue](https://github.com/louistrue)! - Initialize the shared diff runtime at async content comparison, table rekey, and layer merge boundaries before invoking the synchronous Rust facade. Initialization failures propagate and subsequent requests can retry through the shared runtime.
  
  Library users of synchronous merge planning, rebase, revert, comparison, and snapshot hashing must first initialize the shared runtime from `@ifc-lite/diff`, either with `await initDiff()` or, with preloaded WASM input, `initDiffSync(...)`. The merge package receives a minor release for this new initialization prerequisite.

### Patch Changes

- Updated dependencies [[`b46c759`](https://github.com/LTplus-AG/ifc-lite/commit/b46c759601838b5d91dd54e4355feec2fea047af), [`c0acc2d`](https://github.com/LTplus-AG/ifc-lite/commit/c0acc2d4ab9f5d6944183fc45fbc6d9154f448c1), [`f2271ec`](https://github.com/LTplus-AG/ifc-lite/commit/f2271ec4fb5b9bd59fedb7802b3438bbdf0b18ba), [`3474815`](https://github.com/LTplus-AG/ifc-lite/commit/347481535c31077ffbd2f39ea0e38fc446778b65)]:
  - @ifc-lite/diff@0.13.0

## 0.4.9

### Patch Changes

- Updated dependencies [[`41f1ed8`](https://github.com/LTplus-AG/ifc-lite/commit/41f1ed8615cf38c37026aebd9dc5b3e924d8f1bc), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`934eb31`](https://github.com/LTplus-AG/ifc-lite/commit/934eb3192eaf6fa3ea685f4e7bdac1c5dba3f622), [`c7c9b31`](https://github.com/LTplus-AG/ifc-lite/commit/c7c9b3171f8d0281d8a47c4e65f5522abde74400), [`69e151b`](https://github.com/LTplus-AG/ifc-lite/commit/69e151b7c0573402702a9a3ae8f1d54735e24be0), [`70cbe7d`](https://github.com/LTplus-AG/ifc-lite/commit/70cbe7d2428722fc306356adabfa9c8f899731a2)]:
  - @ifc-lite/diff@0.12.0
  - @ifc-lite/ifcx@4.6.0

## 0.4.8

### Patch Changes

- Updated dependencies [[`14b0c89`](https://github.com/LTplus-AG/ifc-lite/commit/14b0c894b28e7d7a6f089fadb6a990f3e6cf43ac), [`97d8add`](https://github.com/LTplus-AG/ifc-lite/commit/97d8add207104d5801c0c8d62e40fa7066e848f8)]:
  - @ifc-lite/diff@0.11.0

## 0.4.7

### Patch Changes

- Updated dependencies [[`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`f942fb6`](https://github.com/LTplus-AG/ifc-lite/commit/f942fb6c48ac9be1464e49fd963340835a72945d), [`58691b3`](https://github.com/LTplus-AG/ifc-lite/commit/58691b362d67ab87f666d76d6ee27e39d1ec45f9), [`2e13572`](https://github.com/LTplus-AG/ifc-lite/commit/2e135720996f3a3d48ec830f6895ac304f69e5dd)]:
  - @ifc-lite/ifcx@4.2.0
  - @ifc-lite/diff@0.10.0

## 0.4.6

### Patch Changes

- Updated dependencies [[`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe), [`0a62c19`](https://github.com/LTplus-AG/ifc-lite/commit/0a62c196a05fb47fc2bf6c0c083ea32ed20dd1d8), [`62a57f7`](https://github.com/LTplus-AG/ifc-lite/commit/62a57f7e991202500b2e9c3d553376f9c45fd2c5), [`e30b86c`](https://github.com/LTplus-AG/ifc-lite/commit/e30b86cacf142c64a3bdbf310861ac7bf12a3f1b), [`fc72af0`](https://github.com/LTplus-AG/ifc-lite/commit/fc72af07fab21f0359002346ae5be60e085b8a41)]:
  - @ifc-lite/diff@0.9.0
  - @ifc-lite/ifcx@4.1.2

## 0.4.5

### Patch Changes

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.
- Updated dependencies [[`b0a6265`](https://github.com/LTplus-AG/ifc-lite/commit/b0a6265a804099b9cea7e55f26fc50825c1df07a), [`eb142e0`](https://github.com/LTplus-AG/ifc-lite/commit/eb142e00bc8ad1d6c699ea42fdbc35a9281d8133), [`cebcb21`](https://github.com/LTplus-AG/ifc-lite/commit/cebcb2133ef672e9199ee2f158578499d449d9e0), [`e986c81`](https://github.com/LTplus-AG/ifc-lite/commit/e986c81bf6d28fec57f1953fa53bf315dbd80a3a), [`8c181c9`](https://github.com/LTplus-AG/ifc-lite/commit/8c181c99f91964402ad352aead36d9619af5b427), [`6e48c4c`](https://github.com/LTplus-AG/ifc-lite/commit/6e48c4c5f441e8a42e4cc55440cf747ad8679f0a), [`8f08715`](https://github.com/LTplus-AG/ifc-lite/commit/8f087158a662a02c01a21dd2546fb863bb24e665), [`9b709c5`](https://github.com/LTplus-AG/ifc-lite/commit/9b709c51480fbabb68167aa4892f7e4c87b0e4e6), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e)]:
  - @ifc-lite/diff@0.8.0
  - @ifc-lite/ifcx@4.0.0

## 0.4.4

### Patch Changes

- [#3127](https://github.com/LTplus-AG/ifc-lite/pull/3127) [`b25b2e7`](https://github.com/LTplus-AG/ifc-lite/commit/b25b2e7387bd365fda02d48095266f16b4f05cd7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Close a live divergence between `applyNode` and `applyNodeCow` in component-state extraction: `applyNodeCow` silently omitted the `ifclite::deleted` tombstone branch that `applyNode` has, so a `DELETED` opinion reaching it fell through into an ordinary component write instead of setting the entity's `deleted`/`explicitDeleted` flags.
  
  This was safe today only because `projectStackStates` bails to the `extractStackState` fallback (never reaching `applyNodeCow`) whenever any layer in the stack carries a `DELETED` opinion — a behavioural delta held safe by a caller's guard rather than by anything structural, and invisible through the public API.
  
  Both functions now delegate to one shared `applyNodeToEntity` core, parameterised only by whether a touched component is copied before mutation (the one real difference: `applyNodeCow`'s clone-on-write entities may still alias untouched ancestor state). No other branch can drift between the two. No public API change.
- Updated dependencies [[`e6caf11`](https://github.com/LTplus-AG/ifc-lite/commit/e6caf11a8f8d9d8634a6811b6705ab3367cd02e0), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e)]:
  - @ifc-lite/ifcx@3.0.0

## 0.4.3

### Patch Changes

- [#2911](https://github.com/LTplus-AG/ifc-lite/pull/2911) [`f31822b`](https://github.com/LTplus-AG/ifc-lite/commit/f31822b0833e1bcd76c43736daf1d76cb3e59914) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the three-way merge, layer diff, and revert-op paths trusting a `stableHash` component match with no fallback content check.
  
  `snapshotOf` (`component-state.ts`) hashes each component's canonical JSON with `stableHash`, and every consumer — the three-way merge's fold/keep-ours decisions, the layer diff's changed-component detection, and revert-op generation — decided "same content" from hash equality alone. `stableHash` is a 64-bit FNV-1a hash: strong, but not cryptographic, and unlike `packages/diff`'s content-match pass (which requires an independent component sub-hash or geometry-hash agreement before trusting a `dataHash` match) nothing here had a fallback. A collision would have silently folded two genuinely different concurrent edits into one — the losing edit vanishes with no conflict raised — or silently skipped reverting a component that had actually changed.
  
  `attributesContentEqual` now verifies with an exact canonical-JSON comparison whenever two hashes already agree, at negligible cost since it only runs on the (common) case of an actual match. No behavior changes for any non-colliding pair.

- [#2783](https://github.com/LTplus-AG/ifc-lite/pull/2783) [`4d1c611`](https://github.com/LTplus-AG/ifc-lite/commit/4d1c611b822e80a6123b040887a31cdb43c460da) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add test coverage pinning the multi-layer suffix fold in the merge fast path.
  
  `projectSide` (`packages/merge/src/component-state.ts`) folds a side's
  suffix layers weakest-first, per attribute — same contract documented on
  `extractStackState`. That ordering was structurally unpinned: every
  `ours`/`theirs` fixture in the suite was a suffix of length exactly 1, so
  "earlier" never existed and the fold could not be observed. Reversing the
  loop left all 94 existing tests green.
  
  Adds:
  - A hand-written fixture (`component-state.test.ts`) with a two-layer
    `ours` suffix that writes the same attribute in both layers (different
    values) plus an attribute written only in the earlier layer, proving
    shadowing is per-attribute rather than wholesale replacement, and
    carrying the fold-order-dependent value into an actual
    `planThreeWayMerge` conflict.
  - A `layersPerSide` parameter on `fast-path-differential.test.ts`'s
    `scenario()` builder so the differential fuzz's fast-path-equals-
    reference proof also covers multi-layer suffixes, not only
    single-layer ones.
  
  No production code changed; `projectSide`'s existing loop order is
  correct (it already applies weakest-first) — only its test coverage was
  missing. Confirmed by reversing the loop locally: the new tests fail
  (RED) and the loop-order mutation at `component-state.ts:179`
  (`extractStackState`'s equivalent fold) still fails the expected 40
  tests across 8 files, confirming both mutation sites are exercised.
  
  Also recorded, not fixed (out of scope for this patch):
  - `merge-layer.ts:41-43` — `applyResolutions`'s `byKey` map uses
    last-insertion-wins with no test submitting two `ResolutionInput`s for
    the same `(path, componentKey)`; may be an undefined contract rather
    than a bug.
  - `ref-flow.ts:109` — `checkRefPolicy`'s `requiredChecks` loop is only
    ever exercised with a single-entry array; which failing check is
    reported first with multiple failures is unpinned (message selection
    only).
- Updated dependencies [[`a29b040`](https://github.com/LTplus-AG/ifc-lite/commit/a29b04069fec3c6b726f49fc58054e535c255034), [`cc19a8d`](https://github.com/LTplus-AG/ifc-lite/commit/cc19a8d4a79a5e8563a90ab663b28e1b93ef9c18), [`36e4eca`](https://github.com/LTplus-AG/ifc-lite/commit/36e4eca3b19a2fe02f1679acc9a2a43cd90aa163), [`a7b8a20`](https://github.com/LTplus-AG/ifc-lite/commit/a7b8a201eaecd411a4246421893e887bf55aafd3)]:
  - @ifc-lite/ifcx@2.3.7

## 0.4.2

### Patch Changes

- Updated dependencies [[`5086c57`](https://github.com/LTplus-AG/ifc-lite/commit/5086c5729b6ae8ad967aafa91d96dfdb37327599)]:
  - @ifc-lite/diff@0.7.0
  - @ifc-lite/ifcx@2.3.6

## 0.4.1

### Patch Changes

- [#2278](https://github.com/LTplus-AG/ifc-lite/pull/2278) [`6635ddf`](https://github.com/LTplus-AG/ifc-lite/commit/6635ddfa91911b0fbc489452c02cf19e232201c3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `componentKeyForAttribute` silently misclassifying a custom-named (not `Pset_`/`Qto_`-prefixed) property or quantity set, breaking whole-set tombstone lookups for it, and fix a member deletion on such a set being routed to a different component than the value it targets — so the member survived the delete.

  `componentKeyForAttribute` bucketed a `bsi::ifc::v5a::<Set>::<Member>` attribute as `pset:<Set>`/`qset:<Set>` only when `<Set>` matched a literal `Pset_`/`Qto_` prefix, falling back to a one-off-per-attribute `attr:<key>` bucket for any other name. `packages/mutations/src/change-set-to-ops.ts` builds `pset:<name>`/`qset:<name>` component keys unconditionally from the mutation type, for any author-chosen name, and `@ifc-lite/collab`'s structured-attribute inflation already disambiguates a custom set name by value shape (typed record -> pset, plain finite number -> quantity) — its own doc comment describes that as a convention "the merge engine's `pset:`/`qset:` component keys... already share", which this package didn't actually hold up.

  The observable break: `apps/viewer/src/lib/layers/publish.ts`'s `buildDeltaNodes` resolves a whole-component tombstone (`DELETE_PROPERTY_SET`/`DELETE_QUANTITY_SET`) by looking up the base state's members under `pset:<name>`/`qset:<name>`. For a custom-named set, that lookup found nothing (the members lived under `attr:<key>` instead), so zero attributes were nulled — deleting a custom-named property set silently did nothing at all, no error, no diagnostic.

  `componentKeyForAttribute` now takes the attribute's value and disambiguates a custom set name by the same shape rule `@ifc-lite/collab` uses. A `null` value (an in-flight single-member deletion, as opposed to a whole-component tombstone) still carries no shape to go on, so that path is unchanged.

- Updated dependencies [[`a220406`](https://github.com/LTplus-AG/ifc-lite/commit/a2204062ba1fc555e4529896cbc82efccc7a5146), [`c866bee`](https://github.com/LTplus-AG/ifc-lite/commit/c866bee62a7d6e40b15a7de63948354cbbe049a7), [`262b9df`](https://github.com/LTplus-AG/ifc-lite/commit/262b9df485e4bfd3760f73c30d93bb518e599b72)]:
  - @ifc-lite/ifcx@2.3.4

## 0.4.0

### Minor Changes

- [#1987](https://github.com/LTplus-AG/ifc-lite/pull/1987) [`ed63063`](https://github.com/LTplus-AG/ifc-lite/commit/ed63063c952bd1804ce83922da80635f03c77193) Thanks [@louistrue](https://github.com/louistrue)! - **diff**: widen `stableHash` from 32-bit to 64-bit FNV-1a (offset basis `0xcbf29ce484222325`, prime `0x100000001b3`, the same offset basis and prime as `rust/processing/src/determinism.rs`, though not byte-compatible with it: this walks UTF-16 code units and the Rust side hashes bytes, so only ASCII input agrees). Output is now 16 zero-padded lowercase hex chars instead of up to 8.

  `matchUnpairedByContent` treats `dataHash` equality as identity — its 1:1 branch retires a real `added` and a real `deleted` — and 32 bits was too narrow for that: collisions between plausible IFC content were findable by enumeration, and exposure grows with the square of the number of fingerprints compared.

  **diff**: `buildDataFingerprint` and `buildComponentFingerprints` no longer hash the assigned type's `GlobalId`; an assigned type is now identified by its `name` and its IFC class. `IfcTypeObject` is an `IfcRoot`, so a from-scratch re-export regenerates the _type's_ GlobalId along with every product's — which changed the content hash of every _typed_ element (walls, doors, windows: most of a real model) on exactly the re-export where nothing substantive changed, and made those elements unable to content-match. `TypeAssignmentInput.globalId` is kept as a field and still accepted, it just no longer participates in any hash. The trade is a real loss of discrimination: two _different_ type entities that share a name and an IFC class now look identical, so re-pointing an element between them does not move its `dataHash`. That needs duplicate type names within one class, and only shows on elements otherwise identical in every attribute, property and quantity.

  **Every fingerprint value changes.** `stableHash`, `buildDataFingerprint`, and `buildComponentFingerprints` all return different strings for the same input than they did before. Nothing in this repo persists these values — base and head are always fingerprinted by the same build, so a normal diff or merge is unaffected — but any caller that has stored fingerprints across sessions and compares old values to new ones must recompute them. Comparing a pre-upgrade hash with a post-upgrade one reports everything as changed.

  **merge**: `snapshotOf` is built on `@ifc-lite/diff`'s `stableHash`, so the `hash` on every `ComponentSnapshot` it returns — and on the `ComponentSnapshot`s carried by `MergeConflict` — changes value with this release. Nothing about the API's shape or its equality semantics changes: two snapshots of the same attributes still hash equal, and a merge or conflict detection run entirely on this version behaves exactly as before. **Stored snapshots do not compare equal across the upgrade**: a hash persisted by an older version will not match the one this version computes for the same attributes, and any comparison that spans the two reports a spurious difference. Recompute rather than migrate. This is an explicit `minor` rather than the automatic dependency `patch` changesets would otherwise apply, because the observable output of a public export changed.

  The collision guards in `diffModels` (bucket by `ifcType`, require `components` agreement) are unchanged, as is the documented residual: a collision confined to `attr:core` still cannot be detected, because FNV-1a's per-character update is a bijection on its state at any width. `buildComponentFingerprints` deliberately drops the type's `GlobalId` too, rather than keeping it as extra collision evidence: the guard's soundness rests on components hashing slices of exactly what `dataHash` hashes whole, and a `type-assignment` sub-hash that saw the GlobalId would veto the genuine re-export matches this release enables.

### Patch Changes

- Updated dependencies [[`d42fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/d42fbf1c7a4abed637b7e80e28cbed69088bc943), [`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f), [`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f), [`dc000cf`](https://github.com/LTplus-AG/ifc-lite/commit/dc000cff25a647d2a224f34a063f84b3d2d84ca8), [`2716893`](https://github.com/LTplus-AG/ifc-lite/commit/2716893ac9d825fc529f3fd8164d9a6f766e87f8), [`620f4d2`](https://github.com/LTplus-AG/ifc-lite/commit/620f4d2100b397d33d2e61440950b7a31660dbb8), [`7261f1a`](https://github.com/LTplus-AG/ifc-lite/commit/7261f1a6a8595350d3ec400212e293a8924d57bf), [`ed63063`](https://github.com/LTplus-AG/ifc-lite/commit/ed63063c952bd1804ce83922da80635f03c77193)]:
  - @ifc-lite/diff@0.6.0

## 0.3.2

### Patch Changes

- Updated dependencies [[`15f5335`](https://github.com/LTplus-AG/ifc-lite/commit/15f53357f30a38d6aef7c9e4394c14400f5222e5)]:
  - @ifc-lite/diff@0.5.0

## 0.3.1

### Patch Changes

- [#1742](https://github.com/LTplus-AG/ifc-lite/pull/1742) [`da19eb6`](https://github.com/LTplus-AG/ifc-lite/commit/da19eb6e6f56384112b71344178d0a317b9986c5) Thanks [@louistrue](https://github.com/louistrue)! - Merging a candidate that is already on the target ref now no-ops (fast-forward with the ref unchanged) instead of refusing with unrelated-base. Published drafts land on their home ref with a declared base equal to the composition they were authored against, which need not be representable on the ref, so re-merging them previously dead-ended. Registry merge previews now also report `ancestor_matched` so clients can warn before an execute would be refused.

## 0.3.0

### Minor Changes

- [#1732](https://github.com/LTplus-AG/ifc-lite/pull/1732) [`5e90494`](https://github.com/LTplus-AG/ifc-lite/commit/5e904942e3fd167d0d0e1a9c37b391d638eb6932) Thanks [@louistrue](https://github.com/louistrue)! - Registry webhooks + auto-merge (08-review.md §8.7, 10-registry.md §10.4): the registry emits HMAC-SHA256-signed events (layer pushed, ref moved/merged, review opened/updated/commented) to configured consumers, and `RefPolicy.autoMerge` merges conflict-free, all-checks-green candidates with a declared base unattended on push — fail-closed with `requireHumanApproval` and for baseless candidates.

## 0.2.0

### Minor Changes

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer PRs foundation (docs/architecture/layer-prs):

  - **ifcx**: deletion-overlay tombstones (`ifclite::deleted`) with shadow/resurrect semantics and child-path shadowing in both composition engines; `bakeLayers` tombstone-free materialization; canonical serialization with blake3 content addressing (`computeLayerId`, `computeStackHash`); provenance manifest v1 (`createProvenanceManifest`, `getProvenance`/`setProvenance`, `validateProvenance`).
  - **diff**: opt-in per-componentKey sub-hash mode (`buildComponentFingerprints`) and `changedComponents` on diff entries; the whole-blob `dataHash` default is unchanged.
  - **extensions**: scope-claim grammar — capability expressions extended with entity selectors (`model.mutate:Pset_FireSafety*@IfcWall&storey=EG`), with grant-coverage and op-level enforcement matching.
  - **mutations**: `changeSetToOps` expressId→GlobalId bridge with blake3 content-derived identity fallback recorded for the manifest `identity_map`.
  - **collab**: `extractMinimalLayer` now expresses deletions (entity tombstones plus `null` removals), closing the documented additive-only deferral; new `publishLayer` freezes a draft into an immutable, content-addressed, provenance-stamped layer.
  - **merge** (new package): three-way merge engine over (entity, componentKey) states with explicit conflict records, resolution application, merge-layer emission with `manifest.merge`, revert (inverse-op layers), and rebase.

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer registry v1 (10-registry.md):

  - **merge**: the ref-merge flow (fast-forward, three-way planning, ref-policy enforcement, unrelated-base refusal) moved into `@ifc-lite/merge` as store-agnostic `mergeIntoRef`/`resolveAncestor`/`checkRefPolicy` over a `LayerRefStore` interface — the CLI and the registry run one decision procedure.
  - **collab-server**: opt-in `layerRegistry` mounts `/api/v1/layers|refs|reviews` — push with a server-side blake3 integrity gate (id recomputed, provenance validated), pull by id, refs with policies (policy-protected refs move only through the merge endpoint, where required checks and approval rules run), and review (PR) objects. Authorization derives from the websocket `authenticate` hook like the blob route: one token scheme for sync, blobs, and the registry; writes require write capability.
  - **cli**: `layer merge` now delegates to the shared flow (behavior unchanged).

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Three-way planning meets the 05 §5.7 budget: a prefix projection fast path plans two 50k-op layers over a 1M-entity model in ~0.6s (was ~11.6s). When ours/theirs extend the ancestor stack, only suffix-touched paths are folded and hashed; untouched components share references and short-circuit on reference equality. Tombstone-bearing stacks keep the reference full extraction, with a differential fuzz suite enforcing equivalence between the two paths. Adds real-model partition fuzz (hello-wall + WekaHills fixtures) and `pnpm --filter @ifc-lite/merge bench`.

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - The layer-diff JSON is now one shared contract: `diffStackStates`/`diffLayerStacks` (`StackDiff` shape, deterministically ordered) live in `@ifc-lite/merge`, and the CLI `layer diff` command and the MCP `diff_layer` tool consume the identical implementation — the two previously separate copies had already drifted on ordering. A byte-exact contract test pins the wire shape the review UI will consume.

### Patch Changes

- Updated dependencies [[`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486)]:
  - @ifc-lite/ifcx@2.3.0
  - @ifc-lite/diff@0.4.0
