---
"@ifc-lite/geometry": major
"@ifc-lite/export": major
---

Breaking: a section export now throws for some files that used to return a result. This affects `GeometryProcessor.planSectionExport` in `@ifc-lite/geometry` and `exportSectionedStep` in `@ifc-lite/export`, which pass on the error from `@ifc-lite/wasm`. `@ifc-lite/wasm` 19 refuses more elements and records, and one refused element or record stops the section export of the whole file. These cases are known:

- a cylindrical face with a zero, negative or missing radius, or a missing or unresolved position (#14118)
- an extruded solid with a zero, negative or non-finite `Depth`, or a tapered solid whose two composite profiles together exceed 4,096 areas or 65,536 outline points (#14107)
- a placement coordinate, or a colour component of a surface style, beyond about 3.4e38, such as `1.E39` (#14498)
- a STEP record with more than 256 attributes, or more than 16,777,216 values (#13610)

Handle the error where you call either function. `exportSectionedStep` without planes still returns the file unchanged.
