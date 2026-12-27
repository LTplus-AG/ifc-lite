---
"@ifc-lite/mutations": minor
---

Preserve a renamed property's file unit, SI scale/offset, and provenance in exported journals and replays when an older edit is redone after a newer deletion or unit edit, and record explicit `unitSiOffset` / `unitUnscaled` on renamed-property journal entries. Reject duplicate property names in `createPropertySet` while continuing to restore older saved snapshots and journals that contain them.
