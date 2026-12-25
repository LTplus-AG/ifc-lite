---
"@ifc-lite/ids-authoring": patch
---

Checking large IDS specification packs with `ifc-lite ids lint` or the IDS editor is much faster, with identical findings, quick fixes, and ordering. Edits and quick-fix checks that leave node structure unchanged no longer rescan every specification in the document, suggestion ranking reuses prepared schema names and skips pairs that cannot meet the score threshold, and overlapping-specification checks group specifications by applicability and required subject instead of comparing every pair.
