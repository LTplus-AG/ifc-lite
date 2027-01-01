---
"@ifc-lite/ifcx": patch
---

Allow `bsi::ifc::presentation::diffuseColor` and `bsi::ifc::presentation::opacity` inherited via the `material` edge from a `bsi::ifc::material` node during parametric bake verification, so coloured material nodes pass verification and re-evaluate cleanly on composed layer edits while non-material templates and geometry/transform overrides remain rejected.
