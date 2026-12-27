---
"@ifc-lite/wasm": patch
---

Keep rooms on adjacent storeys in HBJSON and DFJSON when rounding puts a ceiling just above the next floor. Matching footprints still count as duplicates when the rooms share more than half of each room’s height.
