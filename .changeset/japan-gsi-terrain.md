---
"@ifc-lite/site-context": minor
"@ifc-lite/viewer": patch
---

Add `JAPAN_GSI_TERRAIN` for bounded browser reads of the GSI DEM10B elevation PNGs of the Geospatial Information Authority of Japan. The viewer tries them for sites in Japan when no elevation service is configured, and loads the worldwide terrain for the whole area when they are unavailable. The preview keeps source heights unconverted and records the processed-data credit, missing samples and display-only use.
