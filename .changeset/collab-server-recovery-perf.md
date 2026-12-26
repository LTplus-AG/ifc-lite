---
"@ifc-lite/collab-server": patch
---

Opening a collaboration room that has many saved updates is much faster. Updates stored in S3 are now fetched up to 16 at a time instead of one after the other, and updates are merged in groups, on opening and while edits wait to be saved.
