---
"@ifc-lite/server-bin": patch
---

Parse uploads now use memory-derived upload ceilings and reserve their measured route-specific peak working set before parsing. Impossible reservations are rejected instead of being silently clamped to the whole budget.
