---
"@ifc-lite/parser": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

A length unit whose conversion chain cannot be followed to metres is now refused instead of being read as metres. This covers a chain that loops, names a missing unit or one that cannot be read as a length, or is too long. The parser reports the unit as unconfirmed, and geometry stops with the existing unusable-unit warning. The streamed viewer checks gaps in the initial unit records against the full file before rendering. Partial readers can pass an optional warning callback to `resolveLengthUnit`.
