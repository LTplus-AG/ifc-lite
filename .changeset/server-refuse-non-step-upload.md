---
"@ifc-lite/server-bin": patch
---

Every parse route now refuses an upload that is not IFC-SPF with a `400 BAD_REQUEST`, using the signature rule the CLI and browser loaders apply. ifcXML (plain or gzipped), an empty file and arbitrary bytes used to return `200` with an empty model (0 entities, 0 meshes).
