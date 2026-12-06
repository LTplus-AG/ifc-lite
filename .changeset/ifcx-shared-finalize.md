---
"@ifc-lite/ifcx": patch
---

`parseIfcx`, `parseFederatedIfcx` and `addIfcxOverlay` now share one async finalize step. Results are unchanged. `addIfcxOverlay` awaits it, so a rejection during extraction still rolls the overlay back.
