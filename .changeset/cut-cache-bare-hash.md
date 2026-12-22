---
"@ifc-lite/server-bin": patch
---

Equal elements with openings share one cut again when their records hold a `#` without a number. That `#` was read as entity 0, so each copy was cut on its own.
