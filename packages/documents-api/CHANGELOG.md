# @ifc-lite/documents-api

## 0.2.3

### Patch Changes

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.
- Updated dependencies [[`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`3c86121`](https://github.com/LTplus-AG/ifc-lite/commit/3c86121efd28c07baa639cc13b1cf57c51426b5c)]:
  - @ifc-lite/opencde-foundation@0.4.1

## 0.2.2

### Patch Changes

- Updated dependencies [[`bba0340`](https://github.com/LTplus-AG/ifc-lite/commit/bba03408b8b8108dd3f339481d57f31bb431503e)]:
  - @ifc-lite/opencde-foundation@0.4.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`351ea6d`](https://github.com/LTplus-AG/ifc-lite/commit/351ea6d2de55c1121dcced1e6c36b22888707f66)]:
  - @ifc-lite/opencde-foundation@0.3.0

## 0.2.0

### Minor Changes

- [#5438](https://github.com/LTplus-AG/ifc-lite/pull/5438) [`3edd57d`](https://github.com/LTplus-AG/ifc-lite/commit/3edd57d9bf0b4fddb28da3401bc5cf0189756729) Thanks [@louistrue](https://github.com/louistrue)! - Add `@ifc-lite/documents-api`: client for the buildingSMART OpenCDE Documents API 1.0. `DocumentsApiClient` covers discovery via `@ifc-lite/opencde-foundation`'s `/foundation/versions`, the document-selection flow (`selectDocuments` → the CDE's select-documents UI → `parseSelectDocumentsCallback` → `getSelectedDocuments`), fetching document metadata/versions and downloading a document version, polling for the latest version of a tracked set of documents (`queryDocumentVersions`, with `If-None-Match`/304 support, returning the response ETag to send on the next poll), and the full upload flow (`uploadDocuments` → `parseUploadDocumentsCallback` → `getUploadInstructions` → `uploadFilePart` for each server-specified byte range, including the `multipart_form_data` prefix/suffix wrapping → `completeUpload`/`cancelUpload`).

### Patch Changes

- Updated dependencies [[`3edd57d`](https://github.com/LTplus-AG/ifc-lite/commit/3edd57d9bf0b4fddb28da3401bc5cf0189756729)]:
  - @ifc-lite/opencde-foundation@0.2.0
