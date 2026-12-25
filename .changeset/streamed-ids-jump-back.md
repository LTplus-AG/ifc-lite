---
"@ifc-lite/viewer": patch
---

Large IFC files whose ids often jump back now open. The viewer streams IFC files from 500 MiB and notes where in the file each stretch of rising ids is, for up to 2,097,152 stretches. In an Archicad export with ids in an order like `7357`, `7358`, `7354` that was used up at about 570 MB, and the load stopped with "IFC block index budget exceeded". When there is no more room, the viewer now joins neighbouring stretches, only as far as needed, and goes on. Files that already opened keep their index and are not scanned again.

If a number occurs twice in a streamed file, the properties of a selected object now come from the first record with it, as its shape does. Before, it could be either of the two. A number with many zeros in front, such as `#00000000042`, is now found too.

In a file of this size whose ids are scattered over the whole file without any order, a number still says too little about the place of its record. Such a file opens, but objects the viewer can't gather are missing, and a message says so. A message also gives the number of storeys whose height could not be read, and the properties panel says when the data of the selected object could not be read. Before, both looked as if the file lacked that data.

Stretches with a comment between them are not joined. A file with too many of those still stops with "IFC block index budget exceeded".
