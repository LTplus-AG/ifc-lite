---
"@ifc-lite/viewer": patch
---

A chart reads a property in degrees Celsius with an SI prefix with its zero point. For very large files, a unit with an offset over degrees Celsius is now refused, as for all other files: it counted 68 °F as 20 K.
