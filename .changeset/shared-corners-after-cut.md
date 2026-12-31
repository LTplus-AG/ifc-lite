---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Two faces that meet after a cut now store their shared corner bit for bit alike. Each face used to work out its corners on its own, so the two could end up a rounding step apart, which left a hairline between them and kept a narrow face beside them open, for example a 0.45 mm step along a steel member. Corners that lie farther off a face than rounding explains stay as they were. Overlapping openings also keep their corners: uniting them could move one by up to 0.12 mm.
