# @ifc-lite/source-buildagil

## 0.2.4

### Patch Changes

- [#15856](https://github.com/LTplus-AG/ifc-lite/pull/15856) [`e6aa082`](https://github.com/LTplus-AG/ifc-lite/commit/e6aa0823035ab0414f93679bd132fa9bcb826d14) Thanks [@louistrue](https://github.com/louistrue)! - Index included versions once per Autodesk folder page, reuse buildagil folder order within each project scan, and resolve Dropbox parent IDs only for search results that pass the file filters.
- Updated dependencies [[`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31)]:
  - @ifc-lite/plugin-api@0.7.2

## 0.2.3

### Patch Changes

- [#13475](https://github.com/LTplus-AG/ifc-lite/pull/13475) [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.
- Updated dependencies [[`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`60a6c55`](https://github.com/LTplus-AG/ifc-lite/commit/60a6c55434057288e6308815ce45470c34b66a3c), [`6938168`](https://github.com/LTplus-AG/ifc-lite/commit/6938168dd1bbfcc32d5d0125f34c84c1735497df)]:
  - @ifc-lite/oauth-pkce@0.3.1
  - @ifc-lite/plugin-api@0.7.1

## 0.2.2

### Patch Changes

- Updated dependencies [[`5d2a1c4`](https://github.com/LTplus-AG/ifc-lite/commit/5d2a1c4e95b45f8b782d7d8411ab05a51be3e25c)]:
  - @ifc-lite/plugin-api@0.7.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`dbb660f`](https://github.com/LTplus-AG/ifc-lite/commit/dbb660fecb80156fa194656005d5c4cfb2eed3ae)]:
  - @ifc-lite/plugin-api@0.6.0

## 0.2.0

### Minor Changes

- [#8364](https://github.com/LTplus-AG/ifc-lite/pull/8364) [`95f887e`](https://github.com/LTplus-AG/ifc-lite/commit/95f887e439c5eb7d8e7e5c1843d6dba2be1d7479) Thanks [@louistrue](https://github.com/louistrue)! - Add a buildagil file-source provider: PKCE sign-in through a host relay (buildagil's public client, or a confidential one whose secret the relay adds), project folders built from document paths, IFC search, revision history and version downloads over buildagil's openCDE API.
