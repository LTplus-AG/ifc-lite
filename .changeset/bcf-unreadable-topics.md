---
"@ifc-lite/bcf": patch
---

Opening a BCF file no longer loses parts of it silently in three cases:

- A damaged default `snapshot.png` or `snapshot.jpg` gives a warning, and its topic stays. Before, the whole topic was lost.
- A topic folder without its `markup.bcf` gives a warning that names the folder.
- A viewpoint file in which nothing can be read gives a warning, and a snapshot declared for it still loads. Before, it became an empty viewpoint, sometimes with a generated GUID.
