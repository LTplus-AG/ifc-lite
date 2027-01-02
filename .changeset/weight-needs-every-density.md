---
"@ifc-lite/viewer": patch
"@ifc-lite/parser": patch
---

Measure now uses the current material assignments and density units. It explains when it cannot calculate a mass because a unit is unreadable or the density covers only part of the element. Different densities require known shares of the volume.
