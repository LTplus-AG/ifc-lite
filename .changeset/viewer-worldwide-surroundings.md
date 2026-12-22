---
"@ifc-lite/viewer": minor
---

Site context outside Switzerland now loads detailed public data where it exists: 3DBAG buildings in the Netherlands, IGN buildings and terrain in mainland France, city buildings and terrain in Berlin, and city terrain in Helsinki. A detailed source is used when the model declares the same height system. Everywhere else the panel offers the worldwide terrain and building footprints and marks them as approximate before you load them.

You pick a radius of 100, 200, 300 or 500 m (100 m unless you change it; before, 250, 500 or 1000 m with 500 m preselected) and the layers, load them together with **Load site context**, and can cancel. This replaces the separate buttons for global terrain and building footprints. Each layer shows its state, credits and issues and can be hidden on its own. When the site cannot be converted to a detailed source's coordinate system, the panel says **Source temporarily unavailable**, offers **Try again** and uses the worldwide source until then. A layer that fails to load says so. Changing the georeference or closing the model removes the surroundings loaded for it. Requests name a box placed on a grid of at least 100 m, so the building's exact position is not sent.
