---
"@ifc-lite/bcf": patch
---

Opening a BCF file no longer loses a topic silently in two cases:

- A damaged default `snapshot.png` or `snapshot.jpg` gives a warning, and its topic stays. Before, the whole topic was lost.
- A topic folder directly in the archive that is named by a GUID and holds viewpoint files but no `markup.bcf` gives a warning that names the folder.
