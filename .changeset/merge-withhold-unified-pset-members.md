---
"@ifc-lite/export": patch
---

fix(export): withhold members of unified property/quantity sets in merged STEP export (#12718)

When a later file's property or quantity set unifies onto an earlier one by GlobalId and content, its properties, complex properties and quantities are no longer written with nothing naming them. A member another written set still names stays, and so does one the export selected. Cycles of complex properties that nothing written names are dropped too. A shape the kept product adopts from the repeat is never withheld, even when the later set reaches it through a shape aspect.
