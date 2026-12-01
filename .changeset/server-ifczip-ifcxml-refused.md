---
"@ifc-lite/server-bin": patch
---

The parse routes now refuse an `.ifcZIP` whose model entry is not IFC-SPF with a `400`: ifcXML is named as unsupported, anything else as not an IFC-SPF file. The server reads IFC-SPF only, so such an upload used to return `200` with an empty model (0 entities, 0 meshes). The browser loader already refused it.
