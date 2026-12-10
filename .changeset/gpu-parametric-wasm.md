---
"@ifc-lite/wasm": minor
---

Add opt-in `IFGP` v1 binary GPU parametric descriptor emission (`IfcAPI.setGpuParametricEnabled`, `MeshCollection.takeGpuParametric`, `PartitionedBatch.takeGpuParametric`) for standalone `IfcExtrudedAreaSolid`, `IfcSweptDiskSolid`, `IfcRevolvedAreaSolid`, and `IfcSurfaceCurveSweptAreaSolid` elements. Off by default; zero change to the default CPU path.
