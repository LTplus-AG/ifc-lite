---
"@ifc-lite/server-bin": patch
---

Every parse route now refuses an upload that is not IFC-SPF with a `400 BAD_REQUEST`, using the viewer's STEP header check (after an optional BOM, whitespace and comments, `ISO-10303-21` in any of the spellings the viewer admits, then `;`). ifcXML (plain or gzipped), an empty file and arbitrary bytes used to return `200` with an empty model (0 entities, 0 meshes).
