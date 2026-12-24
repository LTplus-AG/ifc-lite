---
"@ifc-lite/viewer": patch
---

The viewer now cleans up the stored data of streamed IFC files. When a newly opened large file has been prepared and all stored files together take more than 10 GiB, the ones opened longest ago are removed. This is a target, not a fixed ceiling: files that are open in a tab stay, also above it. When there is too little space for a new file, old stored files are removed first, but only if that makes enough room. A removed file opens again as if for the first time.
