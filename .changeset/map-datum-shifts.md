---
"@ifc-lite/data": patch
"@ifc-lite/geo": patch
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
---

Correct map positions in affected coordinate systems, including Finland KKJ, Israel 1993, Hong Kong 1980 and offline Dutch RD. Check earlier files if you picked a place on the IFClite map or used `georef fix` to write the site position. Pick the place again and save, or enter surveyed coordinates. Leave coordinates supplied by the author or surveyor alone.

Explain when a map position is approximate or cannot be verified offline. Refuse EPSG:2000 and EPSG:9311 because the engine cannot apply their required operations.
