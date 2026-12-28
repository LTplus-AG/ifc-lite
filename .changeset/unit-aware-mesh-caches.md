---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Prepare the geometry engine for merged files whose projects use different units. A shape read in one angle unit is no longer reused for the same shape read in another. The engine can keep repeated shapes separately for each set of units, and look up which project, and so which units, an element belongs to. Loading a file still applies the units of its first project throughout. Files with one set of units are meshed as before.
