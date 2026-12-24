---
"@ifc-lite/create": major
"@ifc-lite/cli": minor
---

Write a quantity count with a fraction as the IFC version allows, when creating IFC files.

`addIfcElementQuantity` no longer rounds an `IfcQuantityCount`. IFC2X3 and IFC4 allow a fraction, so `2.5` is now written as `2.5` instead of `3`. This also applies to `ifc-lite create --qset`, which writes IFC4.

Breaking are these refusals, which now throw:

- A count with a fraction in IFC4X3, which allows whole numbers only: `2.5` was written as `3`.
- A `Kind` that is not a quantity class of the IFC version. Such text was written into the file as it was. Upper and lower case and outer blanks do not matter.
