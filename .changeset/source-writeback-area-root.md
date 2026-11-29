---
"@ifc-lite/plugin-api": minor
"@ifc-lite/source-dalux": minor
---

Update the write-back contract. `SourceContainer.acceptsUploads` lets a provider say a container cannot take an upload, so a host does not offer it as a destination. `UploadConflict` gains `destination-refused` with a user-facing `reason`, for a destination the provider refuses before writing anything. The Dalux provider lists file areas with `acceptsUploads: false` and answers `new-file` and `new-location` uploads into a file area's root with `destination-refused`, because sending the area id as the root's folder id is unverified against the live Dalux API.

Providers can implement `canCreateFileIn(containerId)` so the host can also hide the same-folder option for an already loaded file in an unsupported container.

Breaking: On a successful `UploadResult`, `UploadResult.revision` is now `SourceRevision | null`. A null revision means the upload committed but its revision could not be identified. Check that `revision` is non-null before reading `revision.id` or relinking the loaded model.
