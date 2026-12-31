---
"@ifc-lite/source-bimcollab": patch
"@ifc-lite/viewer": patch
---

Fix BIMcollab relay 502 failures when downloading cloud models through the connected space: follow credential-free download redirects to allowlisted Azure Blob and BIMcollab hosts, paginate DataTables index responses by `recordsFiltered` when present, map HTML index responses to 401 and empty 204 responses cleanly, and explain over-limit index errors without exposing upstream response bodies.
