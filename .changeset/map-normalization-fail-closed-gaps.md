---
"@ifc-lite/wasm": patch
"@ifc-lite/export": patch
---

Map-conversion normalization (the Cesium ion compatibility export) now refuses more inputs it cannot carry exactly. Before, these were normalized silently. Both the rigid and the scaled path refuse structural analysis models and structural loads or reactions (`IfcStructuralAnalysisModel`, `IfcStructuralActivity`), as they already refused `IfcStructuralItem`. The rigid path refuses a placement relative to the edited root when no product places it. The scaled path now does what the rigid path already did: it refuses a map whose SourceCRS is not in `IfcProject.RepresentationContexts`, a represented product with no `ObjectPlacement`, and a model with no placed product and no type geometry. It also leaves an unplaced, unrepresented product (such as an unplaced `IfcSite`) without a placement instead of creating one. An uninstantiated type `IfcRepresentationMap` must have an `IfcAxis2Placement` `MappingOrigin`. Every refusal is still atomic, with a warning and no patches.
