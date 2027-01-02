---
"@ifc-lite/wasm": patch
---

Footprints of the CityJSON and GeoParquet exports check their coordinates before their outlines are joined and cleaned. A footprint with an invalid coordinate is left out like the other footprints that cannot be written; GeoParquet counts it in its existing warning.
