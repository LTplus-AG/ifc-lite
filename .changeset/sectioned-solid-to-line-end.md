---
"@ifc-lite/wasm": patch
---

A solid whose sections run past the end of its `IfcPolyline` line is drawn up to that end instead of not at all, if its section stays the same across the end. Nothing is drawn past the line. The load report names the element with its drawn and its authored length in millimetres.
