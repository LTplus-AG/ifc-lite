# @ifc-lite/source-autodesk

## 0.2.6

### Patch Changes

- [#15856](https://github.com/LTplus-AG/ifc-lite/pull/15856) [`e6aa082`](https://github.com/LTplus-AG/ifc-lite/commit/e6aa0823035ab0414f93679bd132fa9bcb826d14) Thanks [@louistrue](https://github.com/louistrue)! - Index included versions once per Autodesk folder page, reuse buildagil folder order within each project scan, and resolve Dropbox parent IDs only for search results that pass the file filters.
- Updated dependencies [[`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31)]:
  - @ifc-lite/plugin-api@0.7.2

## 0.2.5

### Patch Changes

- [#15297](https://github.com/LTplus-AG/ifc-lite/pull/15297) [`838c503`](https://github.com/LTplus-AG/ifc-lite/commit/838c503e5f5c10d2991de71d5d177f46dbafe568) Thanks [@louistrue](https://github.com/louistrue)! - Checking for new versions on open Autodesk Forma proposals reads each site's proposal pages at most once per check and stops paging as soon as every open proposal is found, avoiding repeated page fetches when several proposals from the same site are open.

## 0.2.4

### Patch Changes

- [#13475](https://github.com/LTplus-AG/ifc-lite/pull/13475) [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.
- Updated dependencies [[`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`60a6c55`](https://github.com/LTplus-AG/ifc-lite/commit/60a6c55434057288e6308815ce45470c34b66a3c), [`6938168`](https://github.com/LTplus-AG/ifc-lite/commit/6938168dd1bbfcc32d5d0125f34c84c1735497df)]:
  - @ifc-lite/oauth-pkce@0.3.1
  - @ifc-lite/plugin-api@0.7.1

## 0.2.3

### Patch Changes

- Updated dependencies [[`5d2a1c4`](https://github.com/LTplus-AG/ifc-lite/commit/5d2a1c4e95b45f8b782d7d8411ab05a51be3e25c)]:
  - @ifc-lite/plugin-api@0.7.0

## 0.2.2

### Patch Changes

- Updated dependencies [[`dbb660f`](https://github.com/LTplus-AG/ifc-lite/commit/dbb660fecb80156fa194656005d5c4cfb2eed3ae)]:
  - @ifc-lite/plugin-api@0.6.0

## 0.2.1

### Patch Changes

- [#7572](https://github.com/LTplus-AG/ifc-lite/pull/7572) [`2570adb`](https://github.com/LTplus-AG/ifc-lite/commit/2570adbeed48edea4b65d50b9426ab84936a47cd) Thanks [@louistrue](https://github.com/louistrue)! - Explain when no Autodesk hub has authorized the app instead of showing an empty project list. APS reports these hubs as 403 warnings in a successful response; the provider now raises an `app-not-authorized` error pointing to Custom Integrations, while linked Forma Site Design projects stay listed.

## 0.2.0

### Minor Changes

- [#6825](https://github.com/LTplus-AG/ifc-lite/pull/6825) [`08e0910`](https://github.com/LTplus-AG/ifc-lite/commit/08e09105c67fd7858b64184c9a027717a7f9f7ef) Thanks [@louistrue](https://github.com/louistrue)! - Add Autodesk Forma Data Management file sources, Site Design and Data Exchange catalogs with static PKCE or a hosted session gateway. Pin file/proposal revisions and support version selection, remembered sites, preparation/download progress and cancellation. Native resources use the configured Forma converter or snapshot-checked Windows SDK worker; whole-exchange exports support a stable current snapshot only. Hosted imports use session-owned background jobs and an authenticated remote Windows worker for Railway deployments.

### Patch Changes

- [#6909](https://github.com/LTplus-AG/ifc-lite/pull/6909) [`537a454`](https://github.com/LTplus-AG/ifc-lite/commit/537a454d1ec40f5f3722dfc9ebdfd5be478a1ce0) Thanks [@louistrue](https://github.com/louistrue)! - Refresh the hosted Autodesk session before mutations so an expired session or gateway restart does not prevent reconnecting or signing out. Preserve cancellation before authorization.
- Updated dependencies [[`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2)]:
  - @ifc-lite/plugin-api@0.5.0
  - @ifc-lite/oauth-pkce@0.3.0
