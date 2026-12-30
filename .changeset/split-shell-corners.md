---
"@ifc-lite/wasm": patch
---

A closed body whose shared corners are written a few micrometres apart now faces outwards wherever it stands in the model. Before, a small move or turn could leave it inside out, with dark faces and a negative volume. Corners more than 5 µm apart near the origin are no longer joined, also where they were joined by chance before.
