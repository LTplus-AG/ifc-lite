---
"@ifc-lite/create": major
"@ifc-lite/cli": minor
---

Write text under a numeric property type as a number when creating IFC files.

`addIfcPropertySet` and `ifc-lite create --pset` wrote the text `"12.5"` declared as `IfcReal` as `IFCREAL('12.5')`, which is not valid IFC. It is now `IFCREAL(12.5)`, blank text is written as no value (`$`), and any other text, a fraction such as `"2.5"` under `IfcInteger` included, is refused with an error that names the property and its type. A refused value leaves nothing of its property set in the file. A number under another integer type than `IfcInteger`, for example `IfcPositiveInteger`, is now written without a decimal point. Small property values (below 0.000001), given as text or as a number, keep every digit: `1e-11` was written as `IFCREAL(0.0)` and is now `IFCREAL(1.E-11)`.

Breaking is the refusal: under a numeric type, text that is no number now throws; under an integer type, so do text with a fraction, NaN and numbers from 1e21. `ifc-lite create --pset` then ends with exit code 1 and writes no file.
