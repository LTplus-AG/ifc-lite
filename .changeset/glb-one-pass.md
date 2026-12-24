---
"@ifc-lite/wasm": patch
---

`exportGlb` and `exportGlbNamedByGlobalId` compute every shape once, whatever the size of the file. Files from 64 MB used to be computed twice. Copies of a mapped item are drawn from one stored shape at any size, turn, mirror and scale, indices are 16-bit, and the finished file is handed to JavaScript in blocks, so it no longer has to fit twice into WebAssembly memory. The nodes are in the order of the products in the file. `ifc-lite export --format glb` gains the same.
