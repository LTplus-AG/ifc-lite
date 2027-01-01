---
"create-ifc-lite": patch
---

The three.js, Babylon.js and React starters show every part of a building in its place, and nothing that is not built. Before, the three.js and Babylon.js starters could draw elements metres away from where they belong, and the Babylon.js starter showed the building mirrored. The three.js starter also shows the colours from the file; they were too pale. Library shapes, rooms, zones, openings and virtual elements are left out. Larger files are processed in workers, so the page stays responsive while a model loads. With Vite 7, models above 2 MB also load in development: `@ifc-lite/geometry` is no longer pre-bundled.
