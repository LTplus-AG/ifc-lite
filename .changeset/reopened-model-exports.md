---
"@ifc-lite/viewer": patch
---

Exports of a model opened again from the browser's stored copy contain all shapes, as on the first opening: IFCX with geometry, KMZ, GLB, view PDF and the 3D world view. An export that cannot read all shapes now says so and writes no file, and so does one whose model was turned, moved to another model's coordinates or changed in the meantime. Clash detection, solar studies and spatial queries from scripts refuse in the same cases, and a report leaves out the pictures it cannot aim. Element bounds for scripts, report pictures, moved distances in the comparison, zone and selection volumes, and coordinates in the properties panel are right again too. The world view keeps hidden rooms and openings of such a model hidden, and takes the building off the map with a message when its shapes cannot be read; cancelling an appearance preview that caused this brings it back. A GLB export also keeps the heading of a turned model.
