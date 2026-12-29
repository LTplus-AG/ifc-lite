---
"@ifc-lite/cli": patch
---

Fix a call stack error when `ifc-lite analyze --heatmap` colors large selections. The command now computes the range while reading values and reuses the matched entity IDs.
