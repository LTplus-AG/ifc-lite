# @ifc-lite/source-dalux

## 0.6.3

### Patch Changes

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.
- Updated dependencies [[`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31)]:
  - @ifc-lite/plugin-api@0.7.2

## 0.6.2

### Patch Changes

- [#15307](https://github.com/LTplus-AG/ifc-lite/pull/15307) [`78df141`](https://github.com/LTplus-AG/ifc-lite/commit/78df14128c836ed8f4f321c4b5079230ef245c19) Thanks [@louistrue](https://github.com/louistrue)! - Load the version history of a Dalux model faster: the file lists of its version sets are loaded up to four at a time. When Dalux refuses a request or the connection drops, the lists not yet started are loaded one at a time and refused lists are tried again. When a list stays refused, the history reports that at once instead of asking for every other list first.

## 0.6.1

### Patch Changes

- [#13557](https://github.com/LTplus-AG/ifc-lite/pull/13557) [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13457](https://github.com/LTplus-AG/ifc-lite/pull/13457) [`661a3a1`](https://github.com/LTplus-AG/ifc-lite/commit/661a3a1fe4f3c89bda02220fc82eeda2e5747f4d) Thanks [@louistrue](https://github.com/louistrue)! - Decompose file-area revision polling out of `provider.ts` into `revision-watch.ts` with no public API or behavior changes.
- Updated dependencies [[`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`6938168`](https://github.com/LTplus-AG/ifc-lite/commit/6938168dd1bbfcc32d5d0125f34c84c1735497df)]:
  - @ifc-lite/plugin-api@0.7.1

## 0.6.0

### Minor Changes

- [#11652](https://github.com/LTplus-AG/ifc-lite/pull/11652) [`4d81286`](https://github.com/LTplus-AG/ifc-lite/commit/4d812864a34886f5dfdbdb4148b1e0ffbb28a095) Thanks [@louistrue](https://github.com/louistrue)! - Report pre-upload refusals for restricted file areas, required folder properties, unverifiable base revisions and invalid file names as `destination-refused` conflicts.

- [#11651](https://github.com/LTplus-AG/ifc-lite/pull/11651) [`5d2a1c4`](https://github.com/LTplus-AG/ifc-lite/commit/5d2a1c4e95b45f8b782d7d8411ab05a51be3e25c) Thanks [@louistrue](https://github.com/louistrue)! - Update the write-back contract. `SourceContainer.acceptsUploads` lets a provider say a container cannot take an upload, so a host does not offer it as a destination. `UploadConflict` gains `destination-refused` with a user-facing `reason`, for a destination the provider refuses before writing anything. The Dalux provider lists file areas with `acceptsUploads: false` and answers `new-file` and `new-location` uploads into a file area's root with `destination-refused`, because sending the area id as the root's folder id is unverified against the live Dalux API.
  
  Providers can implement `canCreateFileIn(containerId)` so the host can also hide the same-folder option for an already loaded file in an unsupported container.
  
  Breaking: On a successful `UploadResult`, `UploadResult.revision` is now `SourceRevision | null`. A null revision means the upload committed but its revision could not be identified. Check that `revision` is non-null before reading `revision.id` or relinking the loaded model.

### Patch Changes

- Updated dependencies [[`5d2a1c4`](https://github.com/LTplus-AG/ifc-lite/commit/5d2a1c4e95b45f8b782d7d8411ab05a51be3e25c)]:
  - @ifc-lite/plugin-api@0.7.0

## 0.5.0

### Minor Changes

- [#8648](https://github.com/LTplus-AG/ifc-lite/pull/8648) [`da1cf63`](https://github.com/LTplus-AG/ifc-lite/commit/da1cf63ff43962081b3826895cc427de8b1068da) Thanks [@bruadam](https://github.com/bruadam)! - `DaluxBuildProvider` now implements `listRevisions`, so the viewer's file-browser "Versions" panel works for Dalux files. `capabilities.revisionHistory` flips from `false` to `true` to match.
  
  Dalux has no endpoint that lists a file's revisions directly — only "fetch this exact revision's content" if you already have its id. Version sets are the way in: `GET /2.1/projects/{p}/version_sets` plus `GET /3.0/.../version_sets/{vs}/files` enumerate every revision a project's snapshots pinned, and sweeping them (new `commit-index.ts`) reconstructs each file's history from that.
  
  A history row is a file revision, not a version set: two sets pinning the same revision collapse into one row carrying both set names. The current revision is included even when no set pins it. Rows order by numeric revision number first (highest first), then date, sweep position and revision ID. Missing dates stay blank; raw user IDs are omitted. Incomplete or oversized sweeps are reported as unavailable rather than presented as a complete history.

- [#9526](https://github.com/LTplus-AG/ifc-lite/pull/9526) [`dbb660f`](https://github.com/LTplus-AG/ifc-lite/commit/dbb660fecb80156fa194656005d5c4cfb2eed3ae) Thanks [@bruadam](https://github.com/bruadam)! - The Dalux provider implements `uploadFile` and declares `writeBack: ['new-version', 'new-file', 'new-location']`. It uses Dalux's three-step upload (slot, 4 MiB parts with `Content-Range`, the most the same-origin relay accepts, finalize with `fileId` for a new revision or `folderId` for a new file). It reports `stale-base` and `name-exists` conflicts before sending any bytes, refuses published and shared file areas, refuses folders that require file properties, and carries a file's existing properties onto its new revision. In the browser it needs the relay's upload routes ([#9524](https://github.com/LTplus-AG/ifc-lite/issues/9524)). Part of [#9522](https://github.com/LTplus-AG/ifc-lite/issues/9522).

### Patch Changes

- [#8648](https://github.com/LTplus-AG/ifc-lite/pull/8648) [`da1cf63`](https://github.com/LTplus-AG/ifc-lite/commit/da1cf63ff43962081b3826895cc427de8b1068da) Thanks [@bruadam](https://github.com/bruadam)! - The Dalux revision-history cache now evicts expired project indexes and keeps at most eight, so reopening the browser no longer accumulates full indexes. A pinned label survives a current-file response without `version`, and a newer pinned revision is listed before stale current metadata.

- [#8647](https://github.com/LTplus-AG/ifc-lite/pull/8647) [`ad55253`](https://github.com/LTplus-AG/ifc-lite/commit/ad552530fcf6e4105bb283ee680865b1723fb361) Thanks [@bruadam](https://github.com/bruadam)! - Keep revision-index cache entries scoped to their API client, retry incomplete reads with fresh version-set pins, and use the first valid file timestamp. Project histories beyond the bounded sweep are explicitly incomplete instead of presenting an arbitrary subset as complete.
- Updated dependencies [[`dbb660f`](https://github.com/LTplus-AG/ifc-lite/commit/dbb660fecb80156fa194656005d5c4cfb2eed3ae)]:
  - @ifc-lite/plugin-api@0.6.0

## 0.4.1

### Patch Changes

- Updated dependencies [[`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2)]:
  - @ifc-lite/plugin-api@0.5.0

## 0.4.0

### Minor Changes

- [#6460](https://github.com/LTplus-AG/ifc-lite/pull/6460) [`9bbe599`](https://github.com/LTplus-AG/ifc-lite/commit/9bbe599a1d256bff7648584517eb258bbe42cb65) Thanks [@louistrue](https://github.com/louistrue)! - Report download progress from the Dropbox, OneDrive/SharePoint and Dalux providers. `@ifc-lite/plugin-api` gains `readWithProgress(response, onProgress, fallbackTotal)`, which streams a response body and calls `DownloadOptions.onProgress` about ten times a second, starting at `(0, total)` and ending at `(byteLength, byteLength)`. When `Content-Length` is missing, the total falls back to the file's listed size. The `@ifc-lite/source-fixture` conformance suite now checks that a provider's download progress only increases and ends at the byte length.

### Patch Changes

- Updated dependencies [[`9bbe599`](https://github.com/LTplus-AG/ifc-lite/commit/9bbe599a1d256bff7648584517eb258bbe42cb65)]:
  - @ifc-lite/plugin-api@0.4.0

## 0.3.1

### Patch Changes

- [#3370](https://github.com/LTplus-AG/ifc-lite/pull/3370) [`a76bc4e`](https://github.com/LTplus-AG/ifc-lite/commit/a76bc4ec0df4b683b5d03c89ff3f48fa1ab51057) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix "Failed to fetch" downloading a Dalux Box file for an account on a node other than node1.
  
  `download()` falls back to a `downloadLink`/revision-content URL Dalux hands back when the file carries no known revision id. For an account on, say, node2, that URL points straight at `node2.field.dalux.com` — not the canonical `node1.field.dalux.com` origin every request in this provider is otherwise built against. The client only ever routed URLs matching that canonical origin through the app's same-origin relay, so this one went out as a direct cross-origin fetch to Dalux, which sends no CORS headers on any node, and the browser blocked it.
  
  `getBinary` now recognises a Dalux field-node-shaped URL that lands on a *different* node than `baseUrl` and reroutes it back onto the canonical origin with that node stamped as the relay's `daluxNode` parameter, the same way an explicit node preference is already stamped onto same-origin requests. A genuinely different host (an opaque signed CDN link) is still left byte-for-byte untouched.

- [#3521](https://github.com/LTplus-AG/ifc-lite/pull/3521) [`0e3e71f`](https://github.com/LTplus-AG/ifc-lite/commit/0e3e71fb0a42ea752405a4c54862c8f1159a1ae9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `toSourceFile` now forwards Dalux's `version` field into `SourceFile.meta.version`. `decodeFile` already decoded it, but the mapper dropped it before it reached the `SourceFile` the host consumes — unlike `fileType`/`fileSize`/`lastModified`, which all reach the produced `SourceFile`, or `fileAreaId`/`folderId`, which already flow through the same `meta` bag. `SourceFile.meta` is documented as the provider-specific pass-through channel, and Dalux has no revision-history API to carry a version label through `SourceRevision` the way the msgraph/SharePoint provider does, so `meta` is the only place this value can reach a consumer.

## 0.3.0

### Minor Changes

- [#2796](https://github.com/LTplus-AG/ifc-lite/pull/2796) [`5103734`](https://github.com/LTplus-AG/ifc-lite/commit/51037344717fe3d4c7c138e03f709a01a19ddccd) Thanks [@louistrue](https://github.com/louistrue)! - Let a Dalux user reach their own node. Dalux assigns each customer a node and
  prints its base URL beside the API key, but the base URL was fixed at node1, so
  every customer on node2 or above could not use Dalux Box at all. A new optional
  "API base URL" preference accepts the URL Dalux shows them.
  
  Only the node NAME is taken from that URL, and the relay assembles the origin
  from an anchored allowlist. A caller-supplied base URL is never forwarded,
  because `/api/dalux` is unauthenticated and publicly reachable: any host the
  relay can be aimed at becomes reachable by anyone through our egress IPs.
  Building the origin ourselves bounds that to Dalux.

### Patch Changes

- [#2807](https://github.com/LTplus-AG/ifc-lite/pull/2807) [`a257092`](https://github.com/LTplus-AG/ifc-lite/commit/a2570927c5496fc4a6e3a54183a4f6d99c6f5edf) Thanks [@louistrue](https://github.com/louistrue)! - Fix the Dalux node selection in local development, which was inert. The dev
  proxy was given a `router` callback to pick the upstream per request, but Vite
  has no such option: it uses `http-proxy-3`, while `router` belongs to
  `http-proxy-middleware`. The callback was silently ignored, so a developer on a
  non-default node still reached node1.
  
  Dev now serves `/api/dalux` with the same relay handler production uses, rather
  than a second proxy configuration that can drift from it.

## 0.2.3

### Patch Changes

- [#2630](https://github.com/LTplus-AG/ifc-lite/pull/2630) [`9d6daac`](https://github.com/LTplus-AG/ifc-lite/commit/9d6daac8133a6f41e3d400aa597f73029fde4376) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Gate the eager file-listing sweep on a new provider capability, `eagerFileSweep` ([#2613](https://github.com/LTplus-AG/ifc-lite/issues/2613)).

  `fetchAllFilePages` in the viewer's source browser used to drain every page of a container's `listFiles` up front, unconditionally, for any `FileSourceProvider` — capped at 100,000 items / 5,000 pages, throwing above that. That was fine while Dalux was the only provider (its own UI has no per-folder "load more files" concept, so a full sweep matches its UX), but a provider with a real per-folder file endpoint would have blocked a folder's first render on a full drain, and risked hitting the cap outright on a large folder.

  `ProviderCapabilities` gains `eagerFileSweep?: boolean`, defaulting to off. Off means the viewer pages a container's files incrementally — one page loads eagerly, further pages via a new `loadMoreFiles` (mirroring the existing `loadMoreFolders`) — the same way folder listings already work. `@ifc-lite/source-dalux` sets `eagerFileSweep: true` to keep its existing full-sweep behaviour unchanged. `@ifc-lite/source-fixture`'s `createFixtureSourceProvider` gains a matching `eagerFileSweep` option (default `false`) for testing either path.

  No behaviour change for Dalux, the only provider in production. A future provider that leaves the capability off gets incremental file paging instead of an eager, possibly-failing sweep.

- Updated dependencies [[`9d6daac`](https://github.com/LTplus-AG/ifc-lite/commit/9d6daac8133a6f41e3d400aa597f73029fde4376)]:
  - @ifc-lite/plugin-api@0.3.0

## 0.2.2

### Patch Changes

- [#2253](https://github.com/LTplus-AG/ifc-lite/pull/2253) [`9e6020d`](https://github.com/LTplus-AG/ifc-lite/commit/9e6020d116b2669cfb934cfa40b9f4f74d87fad5) Thanks [@bruadam](https://github.com/bruadam)! - Fix `listProjects` (and any other single-page Dalux listing) failing with `Dalux pagination truncated at <endpoint>: N item(s) remain but the server sent no nextPage link` even when the response was a genuinely complete, final page.

  `fetchPage` previously treated `metadata.totalRemainingItems > 0` combined with an absent `nextPage` link as proof the listing was truncated, and threw `DaluxPaginationError`. In practice Dalux's `/5.1/projects` (and likely other endpoints) can report a positive `totalRemainingItems` on the page that legitimately has no more pages — e.g. a project count of 1 — so that combination isn't actually anomalous. An unofficial third-party reference client (`bruadam/dalux-build`, `javascript/src/utils/pagination.js`) agrees: it never uses `totalRemainingItems` to decide whether to keep paging, only to log progress, and stops purely on the absence of a `nextPage` link.

  `fetchPage` now does the same — a page with no `nextPage` link is always the last page, regardless of `totalRemainingItems`.

  Also fix `listFiles` (and any other paged listing) failing with `Dalux pagination stuck at <endpoint>: server returned the same bookmark again`. `fetchPage` previously treated any bookmark that echoes the one just requested as a broken response. Observed live on `/6.1/projects/.../file_areas/.../files`: Dalux can keep re-sending the same bookmark on what is genuinely the final page (a 0-item page) instead of ever omitting the `nextPage` link, matching how the original Dalux Box integration ([#1761](https://github.com/LTplus-AG/ifc-lite/issues/1761)) and an unofficial third-party reference client (`bruadam/dalux-build`) both treat it.

  `fetchPage` now only treats an echoed bookmark as a clean end of listing when the repeating page is actually empty — Dalux's pagination isn't reliable enough to trust that every echo means "done". An echo that still carries items now throws instead, since that means the server has stopped making forward progress while real data remains unread, and reporting that as a clean, short result would silently drop it. `fetchAllPages`' separate, longer-cycle check (a bookmark resurfacing several pages later, not just on the immediately preceding one) still always throws, regardless of item count — that shape means content already read is about to be handed back again rather than new content ever arriving. A `nextPage` link with no bookmark at all is still treated as a broken response too, since that shape can't be reconciled with "the listing is done".

## 0.2.1

### Patch Changes

- [#2505](https://github.com/LTplus-AG/ifc-lite/pull/2505) [`6c5e0a5`](https://github.com/LTplus-AG/ifc-lite/commit/6c5e0a5d595a032a88725d6091f8fe6751ea5b43) Thanks [@louistrue](https://github.com/louistrue)! - Run the shared `FileSourceProvider` conformance suite against `DaluxBuildProvider`, over a mock of the Dalux Build REST API (`@ifc-lite/source-fixture/conformance`, added as a dev dependency). No runtime code changes: this adds the test wiring the kit was written for but never had.

  Three of the kit's assertions had to be corrected first, because each failed a provider that behaves exactly as the plugin contract specifies. `ListOptions.limit` is documented as a hint, and Dalux's bookmark pagination takes no page-size argument, so the "a real page boundary forces cursor-following to work" check — which forced boundaries by passing `limit` and then counting requests — failed `listProjects`, `listContainers` and `listFiles` on a correct provider. And `RevisionWatchResult.cursor` is optional, documented as what providers with a delta endpoint return, yet the suite required one from every provider declaring `changeDetection`; Dalux polls and correctly returns none. The third is the mirror of that one: the suite asserted unconditionally that `watchRevisions` reports no events for an empty ref list, but the contract tells a delta-backed provider to ignore `refs` and read its cursor, so that assertion rejected a correct change-feed provider and is now scoped to polling providers.

## 0.2.0

### Minor Changes

- [#2023](https://github.com/LTplus-AG/ifc-lite/pull/2023) [`f86436b`](https://github.com/LTplus-AG/ifc-lite/commit/f86436bb464349c7ae653c275cdc13c6c4b1ca8f) Thanks [@louistrue](https://github.com/louistrue)! - First release of `@ifc-lite/source-dalux`, a Dalux Build (Box) file-source provider on the v2 plugin contract (`manifest.api: '^2.0.0'`, declared `capabilities`/`auth`/`permissions.relay`, `Page<T>`-returning listing methods, `SourceFileRef`-based `download`, `watchRevisions`). Closes [#1663](https://github.com/LTplus-AG/ifc-lite/issues/1663).

  Dalux Build's API sends no CORS headers, so browser requests go through the same-origin relay at `/api/dalux` (`vercel.json` rewrite in production, vite proxy in dev), declared in the manifest and validated by the host against its configured routes. The relay refuses upstream redirects that leave the declared host, so a redirect cannot carry the API key off-origin, and it does not forward the key to any other host.

  Talks to the Dalux HTTP API directly rather than through the third-party `dalux-build-api` client.

  `minor`, not `major`, despite superseding an earlier unreleased shape: the package has never been published, so there are no consumers to break, and this repo bumps breaking changes on `0.x` packages as `minor`.

### Patch Changes

- Updated dependencies [[`c8f771c`](https://github.com/LTplus-AG/ifc-lite/commit/c8f771ca15754cf314288f6797ac05a674a1e6b1), [`c8f771c`](https://github.com/LTplus-AG/ifc-lite/commit/c8f771ca15754cf314288f6797ac05a674a1e6b1)]:
  - @ifc-lite/plugin-api@0.2.0
