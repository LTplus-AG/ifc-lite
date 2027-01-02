---
"@ifc-lite/export": patch
"@ifc-lite/mcp": patch
---

LOD1 no longer writes boxes at a guessed size when no project has a usable length unit. Correct the length unit in the IFC file and try again. If some projects have usable units, LOD1 and DemeshSession keep their geometry and report the omission.

Browser exports no longer drop repeated parts. If you pass DemeshSession a processor with instancing enabled, it meshes on the main thread for that export. To keep browser workers available, omit the processor or initialize `new GeometryProcessor({ enableInstancing: false, gpuParametric: false })`. If the processor still sends packed geometry, the session stops before writing an incomplete file.
