---
"@ifc-lite/wasm": patch
---

Stop `UnboundedStreamScanner` from reporting false partial-index counts across streaming chunk boundaries: drawable representation items now use two-generation eviction so bodies before a window boundary stay classified, missing `prodRepMapIds` hints no longer increment `truncatedRecordCount`, and evicting an unpublished pending placement whose products are resolved via `prodUnresolvedParent` no longer increments `truncatedRecordCount`. Unreadable, truncated, refused, and oversized records continue to be counted.
