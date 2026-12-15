# @ifc-lite/opencde-foundation

## 0.4.1

### Patch Changes

- [#13625](https://github.com/LTplus-AG/ifc-lite/pull/13625) [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13511](https://github.com/LTplus-AG/ifc-lite/pull/13511) [`3c86121`](https://github.com/LTplus-AG/ifc-lite/commit/3c86121efd28c07baa639cc13b1cf57c51426b5c) Thanks [@louistrue](https://github.com/louistrue)! - Annotate intentional URL-parse catch blocks with `swallow-ok` comments so both packages report zero escape hatches.

## 0.4.0

### Minor Changes

- [`bba0340`](https://github.com/LTplus-AG/ifc-lite/commit/bba03408b8b8108dd3f339481d57f31bb431503e) Thanks [@louistrue](https://github.com/louistrue)! - BCF API 3.0 support. `discoverBcfService` now negotiates the version (3.0 preferred, 2.1 fallback) and returns it as `version`; pass it to `BcfApiClient`. New `negotiateBcfVersion`, and `resolveBcfService`, which resolves an address without credentials and keeps the version discovery negotiated; `resolveBcfServiceBaseUrl` is deprecated in its favour. On 3.0 the client reads `/auth` and `/current-user` from the Foundation API, `getExtensions` returns `users` and `user_id_type` on both versions, and topics map `server_assigned_id` to the new optional `BCFTopic.serverAssignedId`. New `findFoundationApiBaseUrl` and `foundationApiBaseUrlFrom` in `@ifc-lite/opencde-foundation` read the Foundation API base from `/foundation/versions`.

## 0.3.0

### Minor Changes

- [#6911](https://github.com/LTplus-AG/ifc-lite/pull/6911) [`351ea6d`](https://github.com/LTplus-AG/ifc-lite/commit/351ea6d2de55c1121dcced1e6c36b22888707f66) Thanks [@louistrue](https://github.com/louistrue)! - OpenCDE requests accept an `AbortSignal`, a `timeoutMs` limit and extra headers ([#6896](https://github.com/LTplus-AG/ifc-lite/issues/6896)): `FoundationRequestOptions` and `HttpRequestOptions` gain `signal`, `timeoutMs` and (for the former) `headers`, and an already-aborted signal is refused before `fetch` is called. `BcfApiClient`'s read and write methods take an optional trailing `BcfRequestOptions`. A request rejected after dispatch still has an unknown server outcome; callers must reconcile before resending a write. New `topicToApiWrite` and `viewpointToApi` map `@ifc-lite/bcf` topics and viewpoints to BCF API request bodies (client-owned fields only; `default_visibility` is always written because BCF API defaults it to `false`).

## 0.2.0

### Minor Changes

- [#5438](https://github.com/LTplus-AG/ifc-lite/pull/5438) [`3edd57d`](https://github.com/LTplus-AG/ifc-lite/commit/3edd57d9bf0b4fddb28da3401bc5cf0189756729) Thanks [@louistrue](https://github.com/louistrue)! - Add `@ifc-lite/opencde-foundation`: client for the buildingSMART OpenCDE Foundation API — the services and conventions every OpenCDE API (BCF, Documents, ...) shares. Provides `FoundationApiClient` (versioned `{baseUrl}/{version}` request plumbing, Bearer token injection, `/versions`, `/auth` and `/current-user`), `/foundation/versions`-based API discovery (`getFoundationVersions`, `findApiVersion`, `apiBaseUrlFor`), OAuth2 token exchange for the password, refresh, client-credentials and authorization-code grants plus dynamic client registration, and the `FoundationApiError`/`FoundationAuthenticationError` error types.
  
  `@ifc-lite/bcf-api`'s `BcfApiClient` now extends `FoundationApiClient` and its OAuth2/discovery/error code is this package's, re-exported under its historical names — a refactor with no change to `@ifc-lite/bcf-api`'s public API or behaviour (see that package's own changeset).
