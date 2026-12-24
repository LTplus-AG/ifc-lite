---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Write plain numbers in IFC2X3 structural boundary-condition attributes as bare STEP REAL literals rather than type-qualified wrappers in both the TypeScript and Rust STEP writers.

In IFC2X3, `IfcBoundaryNodeCondition`, `IfcBoundaryNodeConditionWarping`, `IfcBoundaryEdgeCondition`, and `IfcBoundaryFaceCondition` declare their stiffness attributes as direct REAL measures rather than `SELECT` types. Both `serializeQualifiedSelectSlot` (TypeScript) and `qualified_select` / `SELECT_SLOTS` / `SELECT_LEAVES` (Rust) now resolve `SELECT` slots and their members against the file's schema registry instead of always consulting IFC4, so IFC2X3 exports emit bare REAL literals (`2000.`) while IFC4 and IFC4X3 exports keep auto-qualification (`IFCLINEARSTIFFNESSMEASURE(2000.)`).
