---
"@ifc-lite/site-context": minor
"@ifc-lite/geo": patch
---

Add Montréal official CityGML 2.0 LoD2 buildings (`montreal-lod2`) and 2015 bare-earth MNT terrain (`montreal-mnt`) site-context providers in NAD83(CSRS) MTM zone 8 (`EPSG:2950`) / CGVD28 (`EPSG:5713`) with bounded HTTP Range reads, explicit datum verification, honest partial-coverage reporting, and CC BY 4.0 Ville de Montréal / Données Québec attribution.

These readers are for code that uses the package. The IFClite viewer does not offer or request either source: its worldwide catalogue marks both as `degraded` until a `montreal-download-transport` exists.
