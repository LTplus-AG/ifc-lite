---
"@ifc-lite/export": patch
"@ifc-lite/mcp": patch
"@ifc-lite/wasm": patch
---

Merging models no longer misreads the angles, areas and volumes of a model whose units differ from the first model's. Only the length unit was compared, so a model in radians merged into one in degrees kept its numbers and its bends and arcs collapsed, without a warning. By default a model that differs in its length, plane angle, area or volume unit now stays its own `IfcProject`, as one in another length unit already did, and the warning names the units that differ. Rounded conversion factors, such as a degree written as `1.745E-2`, count as the same unit. `unitReconciliation: 'normalize'` does not convert angles, so it also keeps a model in another plane angle unit apart. The merged file is then correct for software that applies each project's own units; ifc-lite's own geometry still reads the whole file in the first project's units. Other units, such as mass, flow, pressure or currency, still do not keep a model apart and their values are still not converted, but the merge now warns and names the units that differ. A repeated GlobalId no longer unifies onto a copy in such a separate project.
