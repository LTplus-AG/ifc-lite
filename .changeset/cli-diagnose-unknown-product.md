---
"@ifc-lite/cli": patch
---

`diagnose-geometry --product <GlobalId>` now refuses a GlobalId that names no entity even when the file has no geometry diagnostics to report. It used to print `null` (or the no-diagnostics line) and exit 0, as if the id had been looked up.
