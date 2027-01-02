---
"@ifc-lite/wasm": patch
---

Speed up opening classification for slabs split into many parts. For hosts with more than 32 openings, the first opening wholly outside its bounds is still classified so misplaced openings can be reported. Further openings outside the bounds skip the classification probes once their bodies have been meshed.
