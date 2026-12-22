---
"@ifc-lite/export": patch
"@ifc-lite/mcp": patch
"@ifc-lite/wasm": patch
---

Merging models no longer misreads the angles, areas and volumes of a model whose units differ from the first model's. Only the length unit was compared, so a model in radians merged into one in degrees kept its numbers and its bends and arcs collapsed, without a warning. By default a model that differs in its length, plane angle, area or volume unit now stays its own `IfcProject`, as one in another length unit already did, and the warning names the units that differ. `unitReconciliation: 'normalize'` does not convert angles, so it also keeps a model in another plane angle unit apart. The merged file is then correct for software that applies each project's own units; ifc-lite's own geometry still reads the whole file in the first project's units. A repeated GlobalId no longer unifies onto a copy in such a separate project.
