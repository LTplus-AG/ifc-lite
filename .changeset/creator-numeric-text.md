---
"@ifc-lite/create": patch
"@ifc-lite/cli": patch
---

Write text under a numeric property type as a number when creating IFC files.

`addIfcPropertySet` and `ifc-lite create --pset` wrote the text `"12.5"` declared as `IfcReal` as `IFCREAL('12.5')`, which is not valid IFC. It is now `IFCREAL(12.5)`, blank text is written as no value (`$`), and any other text is refused with an error that names the property and its type. A number under another integer type than `IfcInteger`, for example `IfcPositiveInteger`, is now written without a decimal point.
