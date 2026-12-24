---
"@ifc-lite/site-context": patch
"@ifc-lite/viewer": patch
---

Return an explicit empty building footprint result with structured diagnostics (`overture-buildings-empty` / `overture-buildings-underground-only`) when Overture Maps lists no above-ground buildings in the requested area instead of throwing an exception, and show a clear localized inline notice in the Site panel without reporting an error (#15131).
