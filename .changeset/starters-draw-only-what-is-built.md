---
"create-ifc-lite": patch
---

The three.js, Babylon.js and React starters draw only what is built. Before, three.js, Babylon and React also drew rooms, openings and type templates; type templates could lie metres away from the building. No building element was in the wrong place there. Only the server README example left out `origin`; now it keeps every part in its place, and it leaves out rooms, openings and type templates too.

The Babylon.js starter showed the building mirrored; now it is the right way round. The three.js starter shows the colours from the file; they were too pale. Choosing a second file while the first one is loading no longer mixes the two models. A file without drawable parts says so and no longer breaks the camera for the next file. Larger files are processed in workers, so the page stays responsive while a model loads.

The READMEs of the two server starters say that the number of meshes the example programs print also counts rooms and openings.
