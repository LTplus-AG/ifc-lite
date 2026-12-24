# @ifc-lite/source-bimcollab

## 0.3.0

### Minor Changes

- [#14508](https://github.com/LTplus-AG/ifc-lite/pull/14508) [`941a4e5`](https://github.com/LTplus-AG/ifc-lite/commit/941a4e5ceff92affd28dfa6bc7bdc4f00f72d26e) Thanks [@louistrue](https://github.com/louistrue)! - Add BIMcollab's UK region to the Documents source. This is built in but not yet confirmed on a real UK space. The provider asks the EU Documents host first. After a 404 or 403 for the space it asks the UK host, and it keeps to the region that serves the space. The user's access token and space ID can therefore reach both regions.
  
  `DirectBimcollabTransport` now accepts only the two BIMcollab Documents origins as its optional second argument and throws for any other. A relay needs the new `docs/uk/<spaceGuid>/…` route to serve UK spaces.

## 0.2.3

### Patch Changes

- [#13625](https://github.com/LTplus-AG/ifc-lite/pull/13625) [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.
- Updated dependencies [[`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`6938168`](https://github.com/LTplus-AG/ifc-lite/commit/6938168dd1bbfcc32d5d0125f34c84c1735497df)]:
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

- [#8321](https://github.com/LTplus-AG/ifc-lite/pull/8321) [`70da3ec`](https://github.com/LTplus-AG/ifc-lite/commit/70da3ece1be6a9b19730cb894d033ee30167650d) Thanks [@louistrue](https://github.com/louistrue)! - Add a BIMcollab Documents file-source provider with host-supplied BCF sessions, same-origin relay and direct API transports, model browsing and revision downloads, and an optional legacy download workaround.
