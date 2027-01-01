---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/viewer": patch
"@ifc-lite/cli": patch
---

A solid whose sections run past the end of its `IfcPolyline` line is drawn up to that end instead of not at all, if its section stays the same across the end. Nothing is drawn past the line. The load report names the element with its drawn and its authored length in millimetres. This has a line of its own in the viewer and the CLI, apart from the work limits. Where several elements share one such solid, or are identical copies with openings, at most one of them is named.
