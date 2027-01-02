# @ifc-lite/bcf-api

## 0.5.3

### Patch Changes

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.
- Updated dependencies [[`94a5907`](https://github.com/LTplus-AG/ifc-lite/commit/94a5907ee3348eecffb732b94d21baf8c9190959), [`a730f5c`](https://github.com/LTplus-AG/ifc-lite/commit/a730f5c909f7d04fee74762120486e73d1afe9f1), [`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8)]:
  - @ifc-lite/bcf@6.3.0

## 0.5.2

### Patch Changes

- [#16012](https://github.com/LTplus-AG/ifc-lite/pull/16012) [`61d92e4`](https://github.com/LTplus-AG/ifc-lite/commit/61d92e4192870b22de658c17cccfa8f0df4faa88) Thanks [@louistrue](https://github.com/louistrue)! - Show the issue number of BCF topics in the viewer (prefixed with `#`, from the topic `index`, or a BCF API 3.0 server's own id) in the topic list, the topic details and publication entries, and search topics by number, title or description. A topic created on the server from the panel takes the number the server assigned at once. The BCF reader and the BCF API mapping drop an `index` that is not a 32-bit integer, which previously loaded and then blocked the export.
- Updated dependencies [[`61d92e4`](https://github.com/LTplus-AG/ifc-lite/commit/61d92e4192870b22de658c17cccfa8f0df4faa88)]:
  - @ifc-lite/bcf@6.2.4

## 0.5.1

### Patch Changes

- [#13592](https://github.com/LTplus-AG/ifc-lite/pull/13592) [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13511](https://github.com/LTplus-AG/ifc-lite/pull/13511) [`3c86121`](https://github.com/LTplus-AG/ifc-lite/commit/3c86121efd28c07baa639cc13b1cf57c51426b5c) Thanks [@louistrue](https://github.com/louistrue)! - Annotate intentional URL-parse catch blocks with `swallow-ok` comments so both packages report zero escape hatches.
- Updated dependencies [[`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`98e1e10`](https://github.com/LTplus-AG/ifc-lite/commit/98e1e10ca45a0322061d42e3981e0256ec117ccf), [`2c98575`](https://github.com/LTplus-AG/ifc-lite/commit/2c98575596a44ddeae61825518084a8fa7f35132), [`d49bf4e`](https://github.com/LTplus-AG/ifc-lite/commit/d49bf4ec6d77503961e41e29af20f78edb0922d0), [`ccc298a`](https://github.com/LTplus-AG/ifc-lite/commit/ccc298a212be9308c34ed8cb0ee5b3ed701f394d), [`3c86121`](https://github.com/LTplus-AG/ifc-lite/commit/3c86121efd28c07baa639cc13b1cf57c51426b5c)]:
  - @ifc-lite/bcf@6.2.1
  - @ifc-lite/opencde-foundation@0.4.1

## 0.5.0

### Minor Changes

- [`bba0340`](https://github.com/LTplus-AG/ifc-lite/commit/bba03408b8b8108dd3f339481d57f31bb431503e) Thanks [@louistrue](https://github.com/louistrue)! - BCF API 3.0 support. `discoverBcfService` now negotiates the version (3.0 preferred, 2.1 fallback) and returns it as `version`; pass it to `BcfApiClient`. New `negotiateBcfVersion`, and `resolveBcfService`, which resolves an address without credentials and keeps the version discovery negotiated; `resolveBcfServiceBaseUrl` is deprecated in its favour. On 3.0 the client reads `/auth` and `/current-user` from the Foundation API, `getExtensions` returns `users` and `user_id_type` on both versions, and topics map `server_assigned_id` to the new optional `BCFTopic.serverAssignedId`. New `findFoundationApiBaseUrl` and `foundationApiBaseUrlFrom` in `@ifc-lite/opencde-foundation` read the Foundation API base from `/foundation/versions`.

### Patch Changes

- Updated dependencies [[`bba0340`](https://github.com/LTplus-AG/ifc-lite/commit/bba03408b8b8108dd3f339481d57f31bb431503e), [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75)]:
  - @ifc-lite/bcf@6.1.0
  - @ifc-lite/opencde-foundation@0.4.0

## 0.4.1

### Patch Changes

- Updated dependencies [[`6e8b8a0`](https://github.com/LTplus-AG/ifc-lite/commit/6e8b8a0bc0213c76bbc0641862a80413f641039e), [`f9ad478`](https://github.com/LTplus-AG/ifc-lite/commit/f9ad4788b243aec5025e77288592692026261d5c)]:
  - @ifc-lite/bcf@6.0.0

## 0.4.0

### Minor Changes

- [#8655](https://github.com/LTplus-AG/ifc-lite/pull/8655) [`87b96f8`](https://github.com/LTplus-AG/ifc-lite/commit/87b96f8f871e3e9ca94a121ebf253fa2d229c675) Thanks [@louistrue](https://github.com/louistrue)! - Add `topicPaging: 'modified-date'` to `fetchProjectAsBCF` for servers that ignore `$skip` (such as buildagil's openCDE API): topics are paged by `modified_date` keyset instead of offset, deduped by guid across inclusive boundaries, and paging stops with a warning instead of silently truncating or looping. The default `'skip'` paging is unchanged.

## 0.3.0

### Minor Changes

- [#6911](https://github.com/LTplus-AG/ifc-lite/pull/6911) [`351ea6d`](https://github.com/LTplus-AG/ifc-lite/commit/351ea6d2de55c1121dcced1e6c36b22888707f66) Thanks [@louistrue](https://github.com/louistrue)! - OpenCDE requests accept an `AbortSignal`, a `timeoutMs` limit and extra headers ([#6896](https://github.com/LTplus-AG/ifc-lite/issues/6896)): `FoundationRequestOptions` and `HttpRequestOptions` gain `signal`, `timeoutMs` and (for the former) `headers`, and an already-aborted signal is refused before `fetch` is called. `BcfApiClient`'s read and write methods take an optional trailing `BcfRequestOptions`. A request rejected after dispatch still has an unknown server outcome; callers must reconcile before resending a write. New `topicToApiWrite` and `viewpointToApi` map `@ifc-lite/bcf` topics and viewpoints to BCF API request bodies (client-owned fields only; `default_visibility` is always written because BCF API defaults it to `false`).

### Patch Changes

- Updated dependencies [[`351ea6d`](https://github.com/LTplus-AG/ifc-lite/commit/351ea6d2de55c1121dcced1e6c36b22888707f66)]:
  - @ifc-lite/opencde-foundation@0.3.0

## 0.2.4

### Patch Changes

- Updated dependencies [[`f64353f`](https://github.com/LTplus-AG/ifc-lite/commit/f64353f10fb643a664a9f3f485ef009b1d2622f8)]:
  - @ifc-lite/bcf@5.0.0

## 0.2.3

### Patch Changes

- [#5438](https://github.com/LTplus-AG/ifc-lite/pull/5438) [`3edd57d`](https://github.com/LTplus-AG/ifc-lite/commit/3edd57d9bf0b4fddb28da3401bc5cf0189756729) Thanks [@louistrue](https://github.com/louistrue)! - Refactor: `BcfApiClient` now extends the new `@ifc-lite/opencde-foundation`'s `FoundationApiClient`, and BCF's OAuth2 token exchange, dynamic client registration, base-URL normalization/retry, and error types are that package's implementation, reached here under their historical BCF names (`normalizeBcfBaseUrl`, `registerBcfClient`, `BcfApiError`, `BcfAuthenticationError`, ...). `BcfApiError` and `BcfAuthenticationError` are thin subclasses of the Foundation errors, so a directly constructed BCF error is named as before too. No change to `@ifc-lite/bcf-api`'s public API or behaviour. Errors still report `name` as `BcfApiError` / `BcfAuthenticationError`, and `BcfApiVersion` and `getVersions(): Promise<BcfApiVersion[]>` keep their `{ version_id, detailed_version? }` shape. The OAuth2 functions are thin wrappers over the Foundation ones.
- Updated dependencies [[`77f5e16`](https://github.com/LTplus-AG/ifc-lite/commit/77f5e16e939aac5d28301c56a29c04472aa90792), [`610c3a1`](https://github.com/LTplus-AG/ifc-lite/commit/610c3a1d60c76850c2d2cc839e176f97ec0e2ca6), [`becc9dc`](https://github.com/LTplus-AG/ifc-lite/commit/becc9dc4bd33267dbe8522f788fb8936dd349b70), [`3edd57d`](https://github.com/LTplus-AG/ifc-lite/commit/3edd57d9bf0b4fddb28da3401bc5cf0189756729)]:
  - @ifc-lite/bcf@4.2.0
  - @ifc-lite/opencde-foundation@0.2.0

## 0.2.2

### Patch Changes

- Updated dependencies [[`9a271dc`](https://github.com/LTplus-AG/ifc-lite/commit/9a271dcb19dff2f9bca72fc3505ce5a71b3e800b)]:
  - @ifc-lite/bcf@4.0.0

## 0.2.1

### Patch Changes

- [#4097](https://github.com/LTplus-AG/ifc-lite/pull/4097) [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Finish renaming the BCF "issues" language to "topics" across the app, docs, and package-facing text. Per the BCF-XML specification, `Topic` is the container element and `Issue` is only one `TopicType` value among several (Request, Comment, Error, Warning, Info); the previous patch fixed the BCF panel's own title, heading, empty-state copy, and topic-title placeholder, and left the rest of the product inconsistent.
  
  Remaining app-visible surfaces now fixed: the Analyze ribbon's "BCF issues" toggle button (a fourth site, alongside the command palette, main toolbar, and workspace-panel controls fixed previously), the compare panel's "Create BCF issue" affordance and "Issue for" header, the auto-created BCF project's default name (`<model>_Issues` → `<model>_Topics`, matching the BCF panel's own default), the landing-page hero animation's "Issue" step label, the MCP playground's BCF category blurb and example export path, and BCF-related copy across three in-app tours (`bcf`, `compare`, `clash`) — tour titles/descriptions plus five step titles/bodies.
  
  Docs updated to match: `docs/index.md`, `README.md`, `docs/guide/quickstart.md`, `docs/guide/bcf.md`, `docs/api/typescript.md`, and the CLI guide/reference's `bcf` examples (`--out topic.bcf`, `bcf list topics.bcf`), which also renamed the example filenames for consistency — they are illustrative only; the CLI has no default BCF filename.
  
  Also reworded now-inconsistent internal comments and JSDoc in the touched files, `@ifc-lite/bcf`'s package README and `createTopic` doc comment, `@ifc-lite/bcf-api`'s README, `@ifc-lite/sdk`'s `bim.bcf` namespace docs, `@ifc-lite/mcp`'s `bcf` tool docblock and fire-rating prompt template, and `@ifc-lite/sandbox`'s clash-to-BCF tool description — all comment/doc-only, no behavior change beyond the CLI's `bcf create` usage-message example (`--title "Issue"` → `--title "Missing door"`, matching the `--help` listing).
  
  Left deliberately unchanged: `bcfHelpers.tsx`'s `TOPIC_TYPES` list and every other real `TopicType` spec value (including the MCP `bcf` tool's `type` default and the sandbox playground's `topicType` default, both `'Issue'`), `ClashPanel`'s unrelated clash-detection "issues", GitHub issue-number references, and `registry.ts`'s `id: 'bcf'` panel key.
- Updated dependencies [[`8eb1c25`](https://github.com/LTplus-AG/ifc-lite/commit/8eb1c258fafc73bd9c83c7af95ba2feebf00fb34), [`49edb1e`](https://github.com/LTplus-AG/ifc-lite/commit/49edb1e62451fe48f799652b2ef95d0c980298d1), [`ad193bd`](https://github.com/LTplus-AG/ifc-lite/commit/ad193bd23fc97b2e7167d740c447ca87680c7c07), [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101), [`c6e4713`](https://github.com/LTplus-AG/ifc-lite/commit/c6e471329c1685e52277a8927da06c452756a4fd)]:
  - @ifc-lite/bcf@3.0.1

## 0.2.0

### Minor Changes

- [#3288](https://github.com/LTplus-AG/ifc-lite/pull/3288) [`9ce6dd2`](https://github.com/LTplus-AG/ifc-lite/commit/9ce6dd2f2a21183423099edcf71675a625613b16) Thanks [@jonatanjacobsson](https://github.com/jonatanjacobsson)! - New package: REST client for buildingSMART BCF API (OpenCDE) servers. Typed BCF API 2.1 endpoints (projects, extensions, topics with OData paging, comments, viewpoints, components, snapshots), OAuth2 password, refresh, and client-credentials grants against the server's discovered token endpoint, and `fetchProjectAsBCF` to pull a whole server project into the `@ifc-lite/bcf` in-memory model with per-item warning degradation.

- [#3906](https://github.com/LTplus-AG/ifc-lite/pull/3906) [`cf1b6b5`](https://github.com/LTplus-AG/ifc-lite/commit/cf1b6b5fa39f46af4a45b0d80fa635a9254e02c3) Thanks [@louistrue](https://github.com/louistrue)! - BCF server sign-in now finds the API when you enter the bare space or instance URL. BIMcollab Nexus (and Solibri's BCF connector) ask for `https://myspace.bimcollab.com`, but the API is served under `/bcf`, so discovery hit `/2.1/auth` and the connect dialog failed with "BCF request failed (HTTP 404)". An address with no path of its own now falls back to `/bcf`, and a failed request names the URL it was made to. `normalizeBcfBaseUrl` also drops a query or fragment now, so a URL copied out of the browser address bar works. New `discoverBcfService` and `resolveBcfServiceBaseUrl` exports replace hand-rolled `normalizeBcfBaseUrl` + `getAuthInfo` pairs.

### Patch Changes

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.
- Updated dependencies [[`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`3284390`](https://github.com/LTplus-AG/ifc-lite/commit/328439014322dafaecb1bc930cd66ce5192c3c74), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`1d51937`](https://github.com/LTplus-AG/ifc-lite/commit/1d519376392e405645166761cc537bfbed9083cf), [`18e4de8`](https://github.com/LTplus-AG/ifc-lite/commit/18e4de865884d3126f478a9081cf56178fefcd00), [`80398a9`](https://github.com/LTplus-AG/ifc-lite/commit/80398a944093e3607944c70803b82d64fc372cba), [`9e45546`](https://github.com/LTplus-AG/ifc-lite/commit/9e455460f81f4bd463ef65116cbd89000e5539f7), [`06f81fe`](https://github.com/LTplus-AG/ifc-lite/commit/06f81fe10ba35a5b8edc7848017017f1f4d045ea), [`3e117c2`](https://github.com/LTplus-AG/ifc-lite/commit/3e117c249e792362ee5ec7eb722cf400ee18940a), [`2329b20`](https://github.com/LTplus-AG/ifc-lite/commit/2329b20506160171da97af7d4dd0cd76ab85f13f), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e)]:
  - @ifc-lite/bcf@3.0.0
