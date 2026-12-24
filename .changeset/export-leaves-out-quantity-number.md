---
"@ifc-lite/export": minor
"@ifc-lite/wasm": minor
"@ifc-lite/sdk": minor
"@ifc-lite/cli": minor
"@ifc-lite/viewer": minor
---

An export to IFC2X3 or IFC4 leaves out `IfcQuantityNumber`, which exists from IFC4X3 on, and says so.

Such a record made the file invalid. This covers quantities added or changed in the session and the conversion of an IFC4X3 file, for elements and types, alone and in a merge. The warning names the set, the quantity, the element and the value. A set that has nothing else in it is left out too. Export to IFC4X3 to keep these quantities.

The warnings of an export now reach the person who runs it: `ifc-lite export` prints them, the viewer shows a notice for scripts that export, and the SDK passes them to the new option `onWarnings` of `bim.export.ifc`, or prints them if it is not set.
