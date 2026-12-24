---
"@ifc-lite/viewer": patch
---

Large IFC files whose ids often jump back now open. The viewer streams IFC files from 500 MiB and notes where in the file each stretch of rising ids is, for up to 2,097,152 stretches. In an Archicad export with ids like `#7357`, `#7358`, `#7354` that was used up at about 570 MB, and the load stopped with "IFC block index budget exceeded". When there is no more room, the viewer now joins neighbouring stretches, only as far as needed, and goes on. Files that already opened keep their index and are not scanned again.

If a number occurs twice in a streamed file, the properties of a selected object now come from the first record with it, as its shape does. Before, it could be either of the two.

In a file of this size whose ids are scattered over the whole file without any order, a number still says too little about the place of its record. Such a file opens, but objects the viewer can't gather are missing, and a message says so.
