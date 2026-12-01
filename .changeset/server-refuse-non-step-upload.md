---
"@ifc-lite/server-bin": minor
---

Every parse route now refuses an upload that is not IFC-SPF with a `400 BAD_REQUEST`. ifcXML (plain or gzipped), an empty file and arbitrary bytes used to return `200` with an empty model (0 entities, 0 meshes).

Uploads must now start with the ISO 10303-21 signature, as the standard requires and as the CLI and viewer already enforce: after an optional UTF-8 BOM, whitespace and `/* */` comments, the identifier `ISO-10303-21`, `ISO 10303-21` or `ISO10303-21` (any letter case), then optional whitespace or comments and `;`. Files without it, including headerless `DATA` fragments, get `400` where the parser used to read them.
