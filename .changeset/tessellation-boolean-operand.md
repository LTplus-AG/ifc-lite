---
"@ifc-lite/export": patch
---

An IFC4 or IFC4X3 face set that a Boolean result names as an operand, and that the IFC2X3 conversion would write as a surface model (an open set, or a closed one split into separate solids or that lost a face), is now refused instead of written as an operand IFC2X3 does not accept. The loss preview reports it blocked (#12742).
