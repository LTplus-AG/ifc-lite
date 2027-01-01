---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Skip redundant whole-file, post-scan, and pre-pass work when scan discovery shows a model lacks the corresponding IFC features (styles, orphan material styles, sliceable material layers, voids, opening fills, space properties, georeferencing, or project declarations), reuse scanned file-order geometry and project spans for RTC detection and declared-unit metadata, and preserve exact strict-real refusal accounting on skipped spans. Output remains bit-identical across valid and malformed models with and without each feature, as long as all projects in the file share one usable length unit and one angle unit. In a file with mixed or unusable units, the native pass now takes the model offset only from elements whose own project has a usable length unit, each in that project's units.
