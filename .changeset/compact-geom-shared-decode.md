---
"@ifc-lite/geometry": patch
---

A compact mesh decoded back to f32 (a page group moved to the bucket path, or a consumer reading its arrays) shares a vertex between corners that read the same record and the same normal, instead of returning three vertices per triangle. Positions and normals are unchanged, so it shades and picks the same, but it no longer takes more memory than its f32 source did. Records from encoders without orientation modes still decode unwelded.
