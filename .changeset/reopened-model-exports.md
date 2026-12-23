---
"@ifc-lite/viewer": patch
---

Exports of a model opened again from the browser's stored copy contain all shapes, as on the first opening: IFCX with geometry, KMZ, GLB, view PDF and the 3D world view. An export says so and writes no file if it cannot read all shapes, if the model is turned or was moved to line up with another model, or if the model is moved, closed or edited in a way that can change a shape while the file is made. Property edits, such as those of other people in a shared session, do not stop it. Clash detection, solar studies and spatial queries from scripts also refuse when shapes cannot be read or the model is turned, and a report leaves out the pictures it cannot aim. Element bounds for scripts, report pictures, moved distances in the comparison, zone and selection volumes, and coordinates in the properties panel are right again too. The world view keeps hidden rooms and openings of such a model hidden, and takes the building off the map with a message when its shapes cannot be read.

For every model, a GLB export now keeps the heading of a turned model, a view PDF is not saved when a model it shows was turned, moved, closed or edited in a way that can change a shape while it was made, report pictures are aimed at where a moved model is when each is taken, and spatial queries from scripts also find an element whose appearance is being previewed.
