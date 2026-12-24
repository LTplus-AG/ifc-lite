---
"@ifc-lite/viewer": patch
---

Objects of a very large IFC file whose position the viewer can't look up are now shown where they belong, and no longer push out others. Each group of them used to get a tile of its own at the origin, and up to 96 of these took all the places. They now share tiles. When the view has everything it asked for, the viewer finds out one by one where these tiles are, and from then on they count by their distance like any other. When eight in a row turned out to be out of view, it goes on after the next camera move. Files opened before are scanned again once.
