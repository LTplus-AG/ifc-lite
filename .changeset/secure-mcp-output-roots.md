---
"@ifc-lite/mcp": minor
"@ifc-lite/flow": minor
"@ifc-lite/cli": minor
---

Bind MCP file outputs and flow checkpoints to retained allowed-root directories so parent swaps, leaf symlinks, and hard-link aliases cannot redirect writes outside the configured roots.

`FileCheckpointStore` now refuses a checkpoint whose path is itself a symbolic link (`ELOOP`), including from `ifc-lite flow-review`; this covers a dangling link at a new checkpoint path too. Point it at the real file instead. A checkpoint write whose new revision is on disk is no longer reported as failed when removing its temp file or its emptied lock fails afterwards. MCP refuses a checkpoint path that is a FIFO or other non-regular file instead of blocking on it. Replacing an existing MCP output now needs a writable parent directory, because the file is swapped in by rename; in a sticky directory such as `/tmp`, another user's file can no longer be replaced. The replaced file keeps its mode but takes the writer's owner and group, and drops ACLs, extended attributes and other hard links. `bcf_export` and `model_save` now create missing parent folders inside the allowed roots, as the other export tools already did, and an existing FIFO, socket or device is refused as a destination. A read-only destination stays refused, and that now includes a read-only sidecar: a GUID map passed to `model_anonymize` or `model_lod` metadata.
