---
"@ifc-lite/viewer": patch
---

A very large IFC file that is opened read-only and holds projects in different units now shows each project in its own length and angle unit, as smaller files already do: size, place, arcs and storey heights. Until now the whole file was drawn in one unit, so a project in millimetres beside one in metres came out 1000 times too large, and a message said so. That message now only appears when a project's unit cannot be read, or when the file has too many relationships or projects to tell them apart.

While such a file still opens, the first picture leaves out objects whose unit is not known yet. If the length unit of the first project cannot be used, the file is refused, wherever in the file that project stands.

Such a file is read twice more the first time it is opened. Files with one project, or with projects in equal units, are scanned once, as before. All files cached for streaming are scanned once more when they are opened again (manifest version 13).
