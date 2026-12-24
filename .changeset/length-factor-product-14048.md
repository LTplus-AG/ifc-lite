---
"@ifc-lite/parser": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

A length unit whose conversion factor overflows or rounds to zero once its component's prefix is applied is now reported as an unusable length unit; the 3D view used to stay empty with no reason. `@ifc-lite/parser` reports such a unit as unknown, and both readers show no unit for one in the project units. A length unit with a known name, such as `FOOT`, keeps its known size in the 3D view, even if the file states another factor.
