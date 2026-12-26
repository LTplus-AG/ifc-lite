---
"@ifc-lite/collab": patch
---

IFCX files written from a shared room (snapshots, user layers, minimal layers) now carry a name, tag or other text that looks like a STEP reference (number sign and 12) as plain text (so a document seeded from such a file holds plain text without the STEP-quoting marker), while internal branch `'layer'` merges keep the marker in the parent document. Previously IFCX files repeated the marked form, so a reader found no name.
