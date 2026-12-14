---
"@ifc-lite/create": patch
"@ifc-lite/export": minor
---

Grid extraction and wall-join ordering no longer load `MutablePropertyView` at runtime, so the viewer keeps the mutation runtime out of its startup bundle. Grid extraction now accepts any overlay exposing the named-edit readers, and wall-join lookups without a view still use the bounded source-inverse path. `@ifc-lite/export` adds `sourceReferencers(store)` for that source-only lookup.
