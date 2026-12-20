---
'@ifc-lite/ifcx': major
'@ifc-lite/geometry': patch
'@ifc-lite/cli': patch
'@ifc-lite/collab': patch
---

Report stored IFCX bake digest failures while retaining the layer. Keep mismatched meshes visible for inspection and separate from geometry available to analysis and export.

Breaking change for IFCX readers. The `meshes` array no longer includes stored geometry that fails its output digest check. To display all geometry, render `displayOnlyMeshes ?? []` alongside `meshes` and use `paramDiagnostics` to warn about affected objects. Keep analysis and export on `meshes` alone.
