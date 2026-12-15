---
"@ifc-lite/mcp": patch
---

`--allow /` (or a drive root such as `C:\`) now admits the paths below it. The root check appended a second separator, so nothing under a filesystem root matched.
