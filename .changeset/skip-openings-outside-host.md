---
"@ifc-lite/wasm": patch
---

Openings that lie wholly outside the element they void are no longer classified for it. A slab split into parts gives every part all of the slab's openings, and each opening was meshed, probed and classified once per part, although it could not cut that part. On a structural model with 26,000 slab parts and about 3,000 openings per slab this took about 80% of the geometry time. An element that its openings consume entirely no longer leaves an empty or sliver mesh behind; other geometry is unchanged.
