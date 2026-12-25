---
"@ifc-lite/wasm": patch
---

Stop `UnboundedStreamScanner` from reporting false partial-index counts across streaming chunk boundaries: drawable representation items now use two-generation eviction (clearing stale entries on any redefinition) so bodies before a window boundary stay classified, missing `prodRepMapIds` hints no longer increment `truncatedRecordCount`, and evicting an unpublished pending placement whose products are resolved via `prodUnresolvedParent` no longer increments `truncatedRecordCount` while preserving re-promotion on redefinition. Unreadable, truncated, refused (including `IfcMappedItem`, `IfcAxis2Placement`, and `IfcLocalPlacement`), and oversized records continue to be counted.
