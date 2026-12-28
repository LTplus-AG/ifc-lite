---
"@ifc-lite/source-bimcollab": minor
"@ifc-lite/viewer": patch
---

Open current BIMcollab models through the connected space when a download link points to a host outside the viewer's public allowlist. The new optional `canFetchPublicHost` callback lets other hosts opt into the same fallback. The viewer keeps the original network restrictions and refuses to substitute the latest model for an older revision.
