---
"@ifc-lite/viewer": patch
---

Reopened models read back their stored shapes for 2D section drawings, extra section caps, plan cuts, zone assignments and volume apportionment, and per-zone geometry splits instead of working only on shapes in memory; interactive views and operations refuse with a message when the stored copy cannot be read or is out of place, and extra section caps clear stale overlays instead of cutting partial geometry (#14770).
