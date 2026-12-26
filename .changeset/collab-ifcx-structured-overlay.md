---
"@ifc-lite/viewer": patch
---

Skip unchanged non-slot structured IFCX attributes (`usd::usdgeom::mesh`, `bsi::ifc::presentation::diffuseColor`, `bsi::ifc::material`, `usd::usdgeom::visibility`, etc.) when remote IFCX overlays or layer branch merges repeat them in IFCX-seeded collaborative rooms, avoiding false edit-refusal notices and undo/redo history invalidation while still reporting genuine edits and preserving local unsent edits.
