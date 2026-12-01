---
"@ifc-lite/server-bin": minor
---

Every parse route now refuses an upload that is not IFC-SPF with a `400 BAD_REQUEST`. ifcXML (plain or gzipped), an empty file and arbitrary bytes used to return `200` with an empty model (0 entities, 0 meshes).

Uploads must now start with the `ISO-10303-21;` signature, after an optional BOM, whitespace and comments, as ISO 10303-21 requires and as the CLI and viewer already enforce. Files without it, including headerless `DATA` fragments, get `400` where the parser used to read them.
