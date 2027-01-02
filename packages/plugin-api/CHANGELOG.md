# @ifc-lite/plugin-api

## 0.7.2

### Patch Changes

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

## 0.7.1

### Patch Changes

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13451](https://github.com/LTplus-AG/ifc-lite/pull/13451) [`6938168`](https://github.com/LTplus-AG/ifc-lite/commit/6938168dd1bbfcc32d5d0125f34c84c1735497df) Thanks [@louistrue](https://github.com/louistrue)! - Decompose manifest/capability and source-model types out of `types.ts` into `manifest-types.ts` and `source-model-types.ts`, removing internal circular type imports (no public API or runtime changes).

## 0.7.0

### Minor Changes

- [#11651](https://github.com/LTplus-AG/ifc-lite/pull/11651) [`5d2a1c4`](https://github.com/LTplus-AG/ifc-lite/commit/5d2a1c4e95b45f8b782d7d8411ab05a51be3e25c) Thanks [@louistrue](https://github.com/louistrue)! - Update the write-back contract. `SourceContainer.acceptsUploads` lets a provider say a container cannot take an upload, so a host does not offer it as a destination. `UploadConflict` gains `destination-refused` with a user-facing `reason`, for a destination the provider refuses before writing anything. The Dalux provider lists file areas with `acceptsUploads: false` and answers `new-file` and `new-location` uploads into a file area's root with `destination-refused`, because sending the area id as the root's folder id is unverified against the live Dalux API.
  
  Providers can implement `canCreateFileIn(containerId)` so the host can also hide the same-folder option for an already loaded file in an unsupported container.
  
  Breaking: On a successful `UploadResult`, `UploadResult.revision` is now `SourceRevision | null`. A null revision means the upload committed but its revision could not be identified. Check that `revision` is non-null before reading `revision.id` or relinking the loaded model.

## 0.6.0

### Minor Changes

- [#9526](https://github.com/LTplus-AG/ifc-lite/pull/9526) [`dbb660f`](https://github.com/LTplus-AG/ifc-lite/commit/dbb660fecb80156fa194656005d5c4cfb2eed3ae) Thanks [@bruadam](https://github.com/bruadam)! - The source provider contract can now describe writing back to a source. A provider may declare `capabilities.writeBack` with any of `new-version`, `new-file` and `new-location`, and implement the optional `uploadFile(ctx, target, bytes, options)`. It returns the created file and revision, or `{ ok: false, conflict }` with `stale-base` (the file changed since the edit's base revision) or `name-exists`. `uploadFile` never overwrites. Existing providers are unaffected: without `writeBack` a provider is read-only. `@ifc-lite/source-fixture` implements the contract (`capabilities.writeBack`, an `uploadFile` failure-injection key), and the conformance kit checks that `uploadFile` is present exactly when `writeBack` lists a mode. Part of [#9522](https://github.com/LTplus-AG/ifc-lite/issues/9522).

## 0.5.0

### Minor Changes

- [#6824](https://github.com/LTplus-AG/ifc-lite/pull/6824) [`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2) Thanks [@louistrue](https://github.com/louistrue)! - Extend source contracts with resource kinds, artifact filenames, availability reasons, preparation progress, provider file filters and cancellable sign-in. OAuth callback waits accept an AbortSignal and release channel resources on cancellation. Preserve optional projected IFCX placement in parse results.

## 0.4.0

### Minor Changes

- [#6460](https://github.com/LTplus-AG/ifc-lite/pull/6460) [`9bbe599`](https://github.com/LTplus-AG/ifc-lite/commit/9bbe599a1d256bff7648584517eb258bbe42cb65) Thanks [@louistrue](https://github.com/louistrue)! - Report download progress from the Dropbox, OneDrive/SharePoint and Dalux providers. `@ifc-lite/plugin-api` gains `readWithProgress(response, onProgress, fallbackTotal)`, which streams a response body and calls `DownloadOptions.onProgress` about ten times a second, starting at `(0, total)` and ending at `(byteLength, byteLength)`. When `Content-Length` is missing, the total falls back to the file's listed size. The `@ifc-lite/source-fixture` conformance suite now checks that a provider's download progress only increases and ends at the byte length.

## 0.3.1

### Patch Changes

- [#5270](https://github.com/LTplus-AG/ifc-lite/pull/5270) [`8327d5f`](https://github.com/LTplus-AG/ifc-lite/commit/8327d5f6a6775df9692e7618a1d02707639eb54e) Thanks [@louistrue](https://github.com/louistrue)! - A host application that builds the viewer from source can now register its own file-source providers at build time: call `mountViewer(root, { sourceProviders: [() => new MyProvider()] })` from `apps/viewer/src/bootstrap.tsx` in its own entry. Each factory is constructed and registered independently, after the built-ins, through `SourceHost.register()`, so version, duplicate-name and relay checks apply unchanged, and a provider that throws or is refused is listed in the Sources panel as failed to register without affecting any other provider. The plugin-api README documents the seam.

## 0.3.0

### Minor Changes

- [#2630](https://github.com/LTplus-AG/ifc-lite/pull/2630) [`9d6daac`](https://github.com/LTplus-AG/ifc-lite/commit/9d6daac8133a6f41e3d400aa597f73029fde4376) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Gate the eager file-listing sweep on a new provider capability, `eagerFileSweep` ([#2613](https://github.com/LTplus-AG/ifc-lite/issues/2613)).

  `fetchAllFilePages` in the viewer's source browser used to drain every page of a container's `listFiles` up front, unconditionally, for any `FileSourceProvider` — capped at 100,000 items / 5,000 pages, throwing above that. That was fine while Dalux was the only provider (its own UI has no per-folder "load more files" concept, so a full sweep matches its UX), but a provider with a real per-folder file endpoint would have blocked a folder's first render on a full drain, and risked hitting the cap outright on a large folder.

  `ProviderCapabilities` gains `eagerFileSweep?: boolean`, defaulting to off. Off means the viewer pages a container's files incrementally — one page loads eagerly, further pages via a new `loadMoreFiles` (mirroring the existing `loadMoreFolders`) — the same way folder listings already work. `@ifc-lite/source-dalux` sets `eagerFileSweep: true` to keep its existing full-sweep behaviour unchanged. `@ifc-lite/source-fixture`'s `createFixtureSourceProvider` gains a matching `eagerFileSweep` option (default `false`) for testing either path.

  No behaviour change for Dalux, the only provider in production. A future provider that leaves the capability off gets incremental file paging instead of an eager, possibly-failing sweep.

## 0.2.0

### Minor Changes

- [#1976](https://github.com/LTplus-AG/ifc-lite/pull/1976) [`c8f771c`](https://github.com/LTplus-AG/ifc-lite/commit/c8f771ca15754cf314288f6797ac05a674a1e6b1) Thanks [@louistrue](https://github.com/louistrue)! - Adds the cloud source plugin architecture. `@ifc-lite/plugin-api` is a dependency-free type surface (`FileSourceProvider`, `PluginContext`, `PluginManifest`, and related types) that third-party file-source plugins implement against, so a provider can be written and versioned without depending on the viewer.

  Architecture originally by @bruadam in [#1761](https://github.com/LTplus-AG/ifc-lite/issues/1761), where it shipped alongside a Dalux Build provider. This change lands the contract, the host and the UI on their own; the providers follow in their own PRs (`@ifc-lite/source-dalux`, then `@ifc-lite/source-msgraph`), so each gets a reviewable diff instead of one 127-file drop.

- [#1976](https://github.com/LTplus-AG/ifc-lite/pull/1976) [`c8f771c`](https://github.com/LTplus-AG/ifc-lite/commit/c8f771ca15754cf314288f6797ac05a674a1e6b1) Thanks [@louistrue](https://github.com/louistrue)! - Reshapes the file-source plugin contract to v2 (`PLUGIN_API_VERSION = '2.0.0'`),
  drawn against two deliberately dissimilar providers rather than one, so that
  provider-specific limitations are declared instead of assumed.

  - `SourceAuth` + `manifest.auth` for providers using interactive sign-in
    (OAuth), alongside the existing preference-based credentials.
  - `manifest.capabilities` replaces implicit behaviour: `containerListing`
    (`direct-children` vs `flat-subtree`), `listFilesIsRecursive`,
    `revisionHistory`, `changeDetection`, `search`, and
    `projectsAreDiscoverableOnly` for stores that cannot enumerate projects.
  - All listing methods return `Page<T>` with an opaque `cursor`; `ListOptions`
    adds `AbortSignal` support throughout.
  - `download` takes a `SourceFileRef` (project + container + file + optional
    revision) instead of a bare file id, removing the need for providers to keep
    an id-to-location cache and crawl on a miss.
  - `ctx.fetchPublic` for pre-signed, credential-free URLs: the host strips every
    header but `Accept` and `Range`, so a provider cannot send a credential to a
    host outside its authenticated allowlist. `permissions.publicNetwork` scopes
    it separately from `permissions.network`.
  - `permissions.relay` declares a same-origin relay for APIs without CORS; hosts
    validate it against the routes they actually serve and refuse registration
    otherwise.
  - `checkRevisions` becomes `watchRevisions`, cursor-based so providers with a
    delta endpoint can poll cheaply; `SourceRevision.version: number` becomes an
    opaque `id: string` plus `label` (SharePoint version labels are `"1.0"`).
  - Adds `satisfiesCaretRange` and `matchesGlob` so host and providers cannot
    disagree about range semantics or what `*.ifc` means.
