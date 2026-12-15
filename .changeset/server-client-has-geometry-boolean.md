---
"@ifc-lite/server-client": patch
---

Decode the server's Boolean `has_geometry` column correctly. Every entity used to read `has_geometry: true`, so the viewer flagged every server entity as having geometry.
