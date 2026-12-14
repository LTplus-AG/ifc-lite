---
'@ifc-lite/viewer': minor
'@ifc-lite/lca': patch
---

Add a life cycle assessment panel. It prices the loaded models' material volumes, unsaved edits included, from the bundled KBOB 2009/1:2022 v9.0 edition and names that edition. It has what-if overrides with undo and redo, colour by impact, and lists every share it could not calculate by reason. In `@ifc-lite/lca`, an element with an unresolved material association reads as unresolved rather than incomplete.
