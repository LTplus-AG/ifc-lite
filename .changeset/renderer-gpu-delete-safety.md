---
"@ifc-lite/renderer": patch
---

Remove textured GPU draws and resources when deleting an entity after CPU geometry release, and prune matching dedicated meshes and pending triangle counts from the non-compact float32 upload queue on entity removal.
