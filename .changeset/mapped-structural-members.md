---
"@ifc-lite/wasm": patch
"@ifc-lite/cli": patch
---

Structural curve and surface members whose topology is placed through an `IfcMappedItem` (`MappedRepresentation`) now mesh like directly represented ones: a curve member's edge becomes its tube and a surface member's face its slab, placed by the mapping once. The member's `Axis` and `Thickness` are read in the member's frame, so a rotated or uniformly scaled mapping no longer turns the tube's sides or changes the slab's thickness. A non-uniformly scaled mapping takes its mean scale. Georeferenced mapped surface members now anchor the model's RTC offset like direct ones.
