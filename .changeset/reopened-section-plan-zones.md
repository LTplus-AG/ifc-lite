---
"@ifc-lite/viewer": patch
---

Reopened models read back their stored shapes for 2D section drawings, extra section caps, plan cuts, zone assignments and volume apportionment, and per-zone geometry splits instead of working only on shapes in memory, and refuse with a message when the stored copy cannot be read or is out of place (#14770).
