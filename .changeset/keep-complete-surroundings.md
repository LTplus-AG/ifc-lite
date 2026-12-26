---
"@ifc-lite/viewer": patch
---

Loading surroundings again no longer replaces a complete detailed layer with an incomplete one when the source stops partway. The complete layer stays, and the Site panel lists what was missing from the new load. This covers the Swiss sources too. A layer is no longer kept when the model has moved to another place without a change to its georeference. The Swiss panel now also lists every reason when a layer fails to load, and a list of more than ten reasons can be opened in full. Loading surroundings now stops when the model is moved or turned while it runs, so nothing for the old place comes in.
