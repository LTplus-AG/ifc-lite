---
"@ifc-lite/viewer": patch
---

Loading surroundings again no longer replaces a complete detailed layer with an incomplete one when the source stops partway. The complete layer stays, and the Site panel lists what was missing from the new load. This covers the Swiss sources too. A layer is no longer kept when the model has moved to another place without a change to its georeference.
