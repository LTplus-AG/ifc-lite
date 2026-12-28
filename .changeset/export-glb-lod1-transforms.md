---
"@ifc-lite/export": patch
---

Compose ancestor and local glTF node transforms in `parseGLBToMeshData` (preserving double-precision `origin`, transforming normals, and reversing winding on mirrored matrices) and convert `generateLod1` fallback boxes from IFC Z-up bounds to viewer Y-up with a double-precision origin.
