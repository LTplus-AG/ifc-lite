---
"@ifc-lite/parser": patch
"@ifc-lite/wasm": patch
"@ifc-lite/viewer": patch
---

An `IfcSIUnit` with an unknown SI prefix (as well as derived units containing one and conversion factors stated in one) now counts as declared but unreadable instead of falling back to plain metres. Property and quantity cards show the authored value without a unit label or display-unit conversion.
